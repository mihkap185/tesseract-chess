// Mihir's clone in a Web Worker. Downloads the two networks the first time it is asked for anything.
// In:  {id, start, moves}. Out: {type:'progress', got, total} | {type:'ready'} | {type:'moves', id, list, source} | {type:'error', id}.
// Tesseract (its own copy here) lists the legal moves and judges how bad a move is. GPL-3.0, see LICENSE.
const V = new URL(self.location).search;   // ?v=N, so a new version of the files is never mixed with an old one
importScripts('/engine/tesseract.js', '/clone/clone-net.js' + V, '/clone/clone-core.js' + V);

let lines = [];
async function get(file, onBytes) {
  const r = await fetch('/clone/' + file + V);
  if (!r.ok) throw new Error(file + ' ' + r.status);
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); n += value.length; onBytes(value.length);
  }
  const out = new Uint8Array(n);
  n = 0;
  for (const p of parts) { out.set(p, n); n += p.length; }
  return out;
}

let engine = null, core = null;
async function load() {
  const info = await (await fetch('/clone/clone.json' + V)).json();
  const total = info.bytes.rapid + info.bytes.enriched;
  let got = 0, said = 0;
  const on = (n) => { got += n; if (got - said > 5e5 || got === total) { said = got; postMessage({ type: 'progress', got, total }); } };
  const [eng, net, rapid, enriched] = await Promise.all([
    TesseractEngine({ print: (l) => lines.push(l), printErr: () => {}, locateFile: (p) => '/engine/' + p }),
    CloneNet({ locateFile: (p) => '/clone/' + p + V }), get('rapid.bin', on), get('enriched.bin', on),
  ]);
  if (rapid.length !== info.bytes.rapid || enriched.length !== info.bytes.enriched) throw new Error('incomplete download');
  eng.ccall('web_init', 'number', ['number'], [16]);
  uci(eng, 'setoption name WebLevel value 10');
  engine = eng; core = new CloneCore(net, info, rapid, enriched);
  postMessage({ type: 'ready' });
}
const uci = (e, cmd) => { lines = []; e.ccall('web_uci', null, ['string'], [cmd]); return lines; };
const posCmd = (start, moves) => (start ? 'fen ' + start : 'startpos') + (moves.length ? ' moves ' + moves.join(' ') : '');
const rules = (pos) => JSON.parse(engine.ccall('web_rules', 'string', ['string'], [pos]));
const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, cp)))) - 1);

// winning chances for the player who just moved, from a quick full-strength look (same as when it was tuned)
function winAfter(start, moves) {
  const pos = posCmd(start, moves), r = rules(pos);
  if (!r.moves.length) return winPct(r.check ? 1500 : 0);
  if (r.insufficient) return 50;
  uci(engine, 'position ' + pos);
  let cp = 0;
  for (const l of uci(engine, 'go nodes 20000')) {
    const m = l.match(/ score (cp|mate) (-?\d+)/);
    if (m) cp = m[1] === 'cp' ? +m[2] : +m[2] > 0 ? 1500 : -1500;
  }
  return winPct(-cp);
}

const done = new Map();   // the game and the ideas often ask about the same position
function answer({ start, moves }) {
  const pos = posCmd(start, moves);
  if (done.has(pos)) return done.get(pos);
  const r = rules(pos);
  let p = core.book(r.fen), source = 'book';
  if (!p) {
    source = 'network';
    const early = !start && moves.length < 10;
    p = core.network(r.fen, moves[moves.length - 1], r.moves, early);
    p = core.care(p, (m) => winAfter(start, moves.concat(m)), early ? r.fen : null);
  }
  const out = { list: Object.entries(p).filter(([m]) => r.moves.includes(m)).sort((a, b) => b[1] - a[1]), source };
  if (done.size > 500) done.clear();
  done.set(pos, out);
  return out;
}

let loading = null;
onmessage = async (e) => {
  try {
    await (loading ||= load());
    postMessage({ type: 'moves', id: e.data.id, ...answer(e.data) });
  } catch (err) {
    loading = null;   // a later request tries again
    postMessage({ type: 'error', id: e.data.id, message: String(err) });
  }
};
