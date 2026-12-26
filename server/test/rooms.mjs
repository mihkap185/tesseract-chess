// Plays against a running server (npm run dev) as two players, a stranger and a cheat.
const HTTP = process.env.ROOMS || 'http://localhost:8787', H = { Origin: 'http://localhost:8765' };
const SLOW = HTTP.includes('localhost') ? 0 : 350; // the internet needs longer than this computer
const sleep = (ms) => new Promise((r) => setTimeout(r, ms < 1000 ? ms + SLOW : ms));
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  -> ' + JSON.stringify(extra))); };
const make = async (tc = '0', side = 'w') => { const r = await fetch(HTTP + '/rooms', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ tc, side }) }); return { status: r.status, ...(await r.json()) }; };
const player = async (code, token) => {
  const ws = new WebSocket(`${HTTP.replace('http', 'ws')}/room/${code}`, { headers: H });
  const p = { ws, all: [], token, closed: null, st: null, send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)) };
  ws.onmessage = (e) => { if (e.data === 'pong') return p.all.push({ t: 'pong' }); const m = JSON.parse(e.data); p.all.push(m); if (m.t === 'state') p.st = m; if (m.t === 'seat') p.token = m.token; };
  ws.onclose = (e) => { p.closed = e.code; };
  await new Promise((r) => { ws.onopen = r; ws.onerror = r; });
  p.send({ t: 'join', token });
  await sleep(150);
  return p;
};
const pair = async (tc, side = 'w') => { const g = await make(tc, side); const a = await player(g.code, g.token), b = await player(g.code); return { g, a, b, w: a.st.you === 'w' ? a : b, k: a.st.you === 'w' ? b : a }; };
const mv = async (p, m, wait = 60) => { p.send({ t: 'move', m, ply: p.st.moves.length, n: p.st.n }); await sleep(wait); };

const basics = async () => {
  const bad = await fetch(HTTP + '/rooms', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' });
  ok('other websites are refused', bad.status === 403, bad.status);
  ok('unknown time control refused', (await make('99+99')).status === 400);
  const none = await player('zzzzzz'); ok('no such game', none.closed === 4004, none.closed);
  const { g, a, b } = await pair('0');
  ok('both seated, game started', a.st.started && a.st.you === 'w' && b.st.you === 'b' && a.st.here.b && b.st.here.w, a.st);
  const c = await player(g.code); ok('third visitor turned away', c.closed === 4003, c.closed);
  const spy = await player(g.code, 'not-the-token'); ok('wrong token turned away', spy.closed === 4003, spy.closed);
  await mv(b, 'e7e5'); ok('black cannot start', a.st.moves.length === 0 && b.all.some((m) => m.t === 'no'));
  await mv(a, 'e2e5'); ok('illegal move refused', a.st.moves.length === 0);
  await mv(a, 'e2e4'); ok('legal move reaches both', b.st.moves[0] === 'e2e4' && a.st.moves[0] === 'e2e4');
  await mv(a, 'd2d4'); ok('no two moves in a row', a.st.moves.length === 1);
  a.send({ t: 'move', m: 'e2e4', ply: 0, n: 1 }); await sleep(60); ok('a move sent twice counts once', a.st.moves.length === 1);
  b.send({ t: 'chat', text: '  hello <b>you</b> what the fuck evil.com ' }); await sleep(60);
  const said = a.all.findLast((m) => m.t === 'said'); ok('chat arrives cleaned', said?.from === 'b' && said.text === 'hello <b>you</b> what the **** [link removed]', said);
  a.send({ t: 'quick', k: 5 }); a.send({ t: 'quick', k: 99 }); a.send({ t: 'chat', text: { x: 1 } }); await sleep(60);
  ok('quick message arrives, nonsense does not', b.all.filter((m) => m.t === 'said' && m.k !== undefined).length === 1 && b.all.findLast((m) => m.t === 'said').k === 5);
  for (let i = 0; i < 8; i++) b.send({ t: 'chat', text: 'spam ' + i }); await sleep(100);
  ok('chat speed limit', b.all.some((m) => m.t === 'slow') && a.all.filter((m) => m.text?.startsWith('spam')).length === 4, a.all.filter((m) => m.t === 'said').length);
  a.send('ping'); await sleep(60); ok('ping answered', a.all.some((m) => m.t === 'pong'));
  a.ws.close(); await sleep(100); ok('friend sees you leave', b.st.here.w === false);
  const a2 = await player(g.code, a.token); ok('back in the same seat with the moves', a2.st?.you === 'w' && a2.st.moves.length === 1 && b.st.here.w, a2.closed);
  const a3 = await player(g.code, a.token); ok('second tab takes over', a2.closed === 4001 && a3.st.you === 'w' && b.st.here.w, a2.closed);
  a3.send('garbage'); await sleep(100); ok('garbage closes only that connection', a3.closed === 4008 && b.closed === null, a3.closed);
  const b2 = await player(g.code, b.token); for (let i = 0; i < 60; i++) b2.ws.readyState === 1 && b2.send({ t: 'draw', n: 1 }); await sleep(150); ok('flooding closes the connection', b2.closed === 4008, b2.closed);
};
const endings = async () => {
  const { a, b, g } = await pair('5+0', 'b');
  ok('host can be black', a.st.you === 'b' && b.st.you === 'w');
  a.send({ t: 'draw', n: 1 }); await sleep(60); ok('no draw offer before the first move', a.st.draw === null);
  for (const [p, m] of [[b, 'f2f3'], [a, 'e7e5'], [b, 'g2g4'], [a, 'd8h4']]) await mv(p, m);
  ok('checkmate', a.st.result?.winner === 'b' && a.st.result.why === 'checkmate', a.st);
  a.send({ t: 'resign', n: 1 }); await mv(b, 'a2a3'); ok('nothing changes after the end', b.st.moves.length === 4 && b.st.result.winner === 'b');
  a.send({ t: 'rematch', n: 1 }); await sleep(60); ok('rematch is asked', b.st.rematch === 'b' && b.st.result);
  b.send({ t: 'rematch', n: 1 }); await sleep(60); ok('rematch swaps colors, new clocks', a.st.you === 'w' && b.st.you === 'b' && a.st.n === 2 && !a.st.moves.length && !a.st.result && a.st.clock.w === 300000, a.st);
  b.send({ t: 'resign', n: 1 }); await sleep(60); ok('old-game message ignored', !b.st.result);
  await mv(a, 'e2e4'); a.send({ t: 'draw', n: 2 }); await sleep(60); ok('draw offered', b.st.draw === 'w');
  await mv(b, 'e7e5'); ok('moving declines it', b.st.draw === null);
  b.send({ t: 'draw', n: 2 }); await sleep(50); a.send({ t: 'nodraw', n: 2 }); await sleep(50); ok('decline', b.st.draw === null && !b.st.result);
  a.send({ t: 'draw', n: 2 }); await sleep(50); b.send({ t: 'draw', n: 2 }); await sleep(50); ok('draw agreed', a.st.result?.winner === null && a.st.result.why === 'agreement', a.st.result);
  a.ws.close(); await sleep(50); const a2 = await player(g.code, a.token); ok('seat kept after a color swap', a2.st.you === 'w', a2.st);
  const w = await make('0'); const h = await player(w.code, w.token); h.send({ t: 'cancel' }); await sleep(150);
  const late = await player(w.code); ok('cancelled game is gone', h.closed === 4004 && late.closed === 4004, [h.closed, late.closed]);
};
const clocks = async () => {
  const { w, k } = await pair('1+0');
  await sleep(1500); await mv(w, 'e2e4'); ok('clock waits for the first move', w.st.clock.w > 59800, w.st.clock);
  await sleep(2000); await mv(k, 'e7e5'); ok('thinking time is charged', Math.abs(k.st.clock.b - 57940 + SLOW) < 250, k.st.clock);
  const t = Date.now(); w.ws.close(); // White leaves: the server must still call time
  while (!k.st.result && Date.now() - t < 63000) await sleep(100);
  ok('time runs out while away, on time', k.st.result?.winner === 'b' && k.st.result.why === 'timeout' && Math.abs(Date.now() - t - 60000) < 700 && k.st.clock.w === 0, [k.st.result, Date.now() - t]);
};
await Promise.all([basics(), endings(), process.argv[2] === 'quick' ? null : clocks()]); // clocks takes a minute
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
