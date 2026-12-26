// Online friend games. POST /rooms makes a room and returns its code; both players then connect to /room/<code>
// by WebSocket. The room (one Durable Object per game) is the referee: it checks moves, keeps the clocks and
// decides the result. Seats are held by secret tokens, so a refresh or a lost connection gets you back in.
import { DurableObject } from 'cloudflare:workers';
import { Game } from './rules.js';
import { cleanChat } from './chat.js';

const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i: easy to read out
const TIMES = ['0', '1+0', '3+2', '5+0', '10+0', '10+5', '15+10', '30+0'];
const QUICK = 8; // how many quick messages the website has
const HOUR = 3600e3;
const KEEP_WAITING = 24 * HOUR, KEEP_PLAYING = 7 * 24 * HOUR, KEEP_OVER = 24 * HOUR;

const allowed = (origin) => {
  try {
    const { protocol, hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1'
      || (protocol === 'https:' && (hostname === 'tesseract-chess.pages.dev' || hostname.endsWith('.tesseract-chess.pages.dev')));
  } catch { return false; }
};
const randomCode = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), (n) => CODE_CHARS[n % CODE_CHARS.length]).join('');

export default {
  async fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get('Origin') || '';
    if (!allowed(origin)) return new Response('Forbidden', { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' };
    if (request.method === 'OPTIONS') return new Response(null, { headers });
    const ip = request.headers.get('CF-Connecting-IP') || 'local';

    if (url.pathname === '/rooms' && request.method === 'POST') {
      if (!(await env.CREATE_LIMIT.limit({ key: ip })).success) return Response.json({ error: 'slow' }, { status: 429, headers });
      const want = await request.json().catch(() => null);
      if (!want || !TIMES.includes(want.tc) || !['w', 'b', 'r'].includes(want.side)) return Response.json({ error: 'bad' }, { status: 400, headers });
      for (let i = 0; i < 5; i++) {
        const code = randomCode();
        const token = await env.ROOMS.getByName(code).create(want.tc, want.side);
        if (token) return Response.json({ code, token }, { headers });
      }
      return Response.json({ error: 'busy' }, { status: 503, headers });
    }

    const m = url.pathname.match(/^\/room\/([a-z0-9]{6})$/);
    if (!m) return new Response('Not found', { status: 404, headers });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426, headers });
    if (!(await env.JOIN_LIMIT.limit({ key: ip })).success) return new Response('Too many tries', { status: 429, headers });
    return env.ROOMS.getByName(m[1]).fetch(request);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.g = ctx.storage.kv.get('game') || null; // everything about the game; written back after every change
    this.chess = null;                           // the position, rebuilt from the moves when needed
    this.recent = new Map();                     // per connection: times of recent messages (speed limit)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---- set-up ----
  create(tc, side) {
    if (this.g) return null;
    const host = side === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : side;
    const token = crypto.randomUUID();
    const [min, inc] = tc.split('+').map(Number);
    this.g = {
      tc: tc === '0' ? null : { base: min * 60e3, inc: inc * 1e3 },
      tokens: { [host]: token }, started: false, n: 1, moves: [], clock: null, turnAt: 0, result: null, draw: null, rematch: null, touched: Date.now(),
    };
    this.save();
    return token;
  }
  begin() {
    const { g } = this;
    Object.assign(g, { started: true, moves: [], result: null, draw: null, rematch: null, turnAt: Date.now(), clock: g.tc ? { w: g.tc.base, b: g.tc.base } : null });
    this.chess = new Game();
  }
  board() { return (this.chess ||= new Game(this.g.moves)); }
  // time left for the side to move; the clocks start after White's first move, like everywhere on the site
  left(c) {
    const { g } = this;
    const running = !g.result && g.moves.length > 0 && this.board().turn === c;
    return g.clock[c] - (running ? Date.now() - g.turnAt : 0);
  }
  save() {
    const { g, ctx } = this;
    g.touched = Date.now();
    ctx.storage.kv.put('game', g);
    this.wake();
  }
  expiry() { const { g } = this; return g.touched + (!g.started ? KEEP_WAITING : g.result ? KEEP_OVER : KEEP_PLAYING); }
  wake() { // one alarm: the next flag fall, or the day this room is thrown away
    const { g } = this;
    let at = this.expiry();
    if (g.started && g.clock && !g.result && g.moves.length) at = Math.min(at, Date.now() + Math.max(0, this.left(this.board().turn)) + 5);
    this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    if (!this.g) return;
    if (this.flag()) return;
    if (Date.now() >= this.expiry()) {
      return this.close();
    }
    this.wake();
  }
  async close() { // throw the room away
    this.g = this.chess = null;
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'closed');
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  // has the side to move run out of time?
  flag() {
    const { g } = this;
    if (!g.started || !g.clock || g.result || !g.moves.length) return false;
    const c = this.board().turn;
    if (this.left(c) > 0) return false;
    this.finish(this.board().timeout(), { [c]: 0 });
    return true;
  }
  finish(result, clock = {}) {
    const { g } = this;
    if (g.clock) { const c = this.board().turn; g.clock[c] = Math.max(0, this.left(c)); Object.assign(g.clock, clock); }
    g.result = result; g.draw = null; g.rematch = null;
    this.save();
    this.tell();
  }

  // ---- connections ----
  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    if (this.g) this.ctx.acceptWebSocket(server);
    else { server.accept(); server.close(4004, 'no such game'); }
    return new Response(null, { status: 101, webSocket: client });
  }
  seatOf(ws) { return ws.deserializeAttachment()?.seat || null; }
  seated(c, not) { return this.ctx.getWebSockets().filter((ws) => ws !== not && ws.readyState === 1 && this.seatOf(ws) === c); }
  tell(not) { // the whole state, to both players
    const { g } = this;
    const here = { w: this.seated('w', not).length > 0, b: this.seated('b', not).length > 0 };
    const clock = g.clock && { w: Math.max(0, this.left('w')), b: Math.max(0, this.left('b')) };
    for (const c of ['w', 'b']) {
      const msg = JSON.stringify({ t: 'state', you: c, n: g.n, tc: g.tc, started: g.started, moves: g.moves, clock, result: g.result, draw: g.draw, rematch: g.rematch, here });
      for (const ws of this.seated(c, not)) ws.send(msg);
    }
  }
  join(ws, token) {
    const { g } = this;
    let seat = typeof token === 'string' ? ['w', 'b'].find((c) => g.tokens[c] === token) : null;
    if (!seat) {
      seat = ['w', 'b'].find((c) => !g.tokens[c]);
      if (!seat) return ws.close(4003, 'full');
      g.tokens[seat] = crypto.randomUUID();
      this.begin();
      this.save();
      ws.send(JSON.stringify({ t: 'seat', token: g.tokens[seat] }));
    }
    for (const old of this.seated(seat, ws)) { old.serializeAttachment({ seat: null }); old.close(4001, 'opened elsewhere'); }
    ws.serializeAttachment({ seat });
    if (!this.flag()) this.tell();
  }
  webSocketMessage(ws, data) {
    if (!this.g) return ws.close(4004, 'no such game');
    // speed limits: 40 messages in 10 s overall, 5 of them chat
    const now = Date.now(), times = (this.recent.get(ws) || []).filter(([t]) => now - t < 10e3);
    let msg = null;
    if (typeof data === 'string' && data.length <= 2000) try { msg = JSON.parse(data); } catch { /* not ours */ }
    if (!msg || typeof msg !== 'object' || times.length >= 40) return ws.close(4008, 'bad message');
    const chat = msg.t === 'chat' || msg.t === 'quick';
    times.push([now, chat]);
    this.recent.set(ws, times);

    const seat = this.seatOf(ws), { g } = this;
    if (msg.t === 'join') return seat ? undefined : this.join(ws, msg.token);
    if (msg.t === 'cancel' && seat && !g.started) return this.close();
    if (!seat || !g.started) return;
    const other = seat === 'w' ? 'b' : 'w', live = !g.result;

    if (chat) {
      if (times.filter(([, c]) => c).length > 5) return ws.send(JSON.stringify({ t: 'slow' }));
      const say = msg.t === 'quick' ? (Number.isInteger(msg.k) && msg.k >= 0 && msg.k < QUICK ? { k: msg.k } : null) : { text: cleanChat(msg.text) };
      if (!say || say.text === '') return;
      for (const c of ['w', 'b']) for (const s of this.seated(c)) s.send(JSON.stringify({ t: 'said', from: seat, ...say }));
      return;
    }
    const refuse = () => { ws.send(JSON.stringify({ t: 'no' })); this.tell(); };
    if (msg.n !== g.n) return refuse(); // meant for the previous game of a rematch
    if (msg.t === 'move') {
      if (this.flag()) return;
      const chess = this.board();
      if (!live || chess.turn !== seat || msg.ply !== g.moves.length || typeof msg.m !== 'string' || !chess.isLegal(msg.m)) return refuse();
      if (g.clock) {
        g.clock[seat] = Math.max(1, this.left(seat)) + g.tc.inc;
        g.turnAt = now;
      }
      g.moves.push(msg.m);
      chess.push(msg.m);
      if (g.draw === other) g.draw = null; // moving on declines the offer
      const end = chess.outcome();
      if (end) { g.result = end; g.draw = null; }
    } else if (msg.t === 'resign' && live) {
      return this.finish({ winner: other, why: 'resignation' });
    } else if (msg.t === 'draw' && live && g.moves.length) {
      if (g.draw === other) return this.finish({ winner: null, why: 'agreement' });
      g.draw = seat;
    } else if (msg.t === 'nodraw' && live && g.draw) {
      g.draw = null;
    } else if (msg.t === 'rematch' && !live) {
      if (g.rematch === other) {
        g.tokens = { w: g.tokens.b, b: g.tokens.w }; // swap colours
        for (const s of this.ctx.getWebSockets()) { const c = this.seatOf(s); if (c) s.serializeAttachment({ seat: c === 'w' ? 'b' : 'w' }); }
        g.n++;
        this.begin();
      } else g.rematch = seat;
    } else return;
    this.save();
    this.tell();
  }
  webSocketClose(ws) {
    try { ws.close(); } catch { /* already closed */ } // answer at once, or the browser waits 10 s before it reconnects
    this.gone(ws);
  }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    this.recent.delete(ws);
    if (this.g && this.seatOf(ws)) this.tell(ws);
  }
}
