// Online friend games: the connection to the game server (server/ in the repository). It joins a room, comes back
// by itself after a lost connection, and hands every message to the page. app.js does the chess and the buttons.
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const SERVER = LOCAL ? 'http://localhost:8787' : 'https://tesseract-rooms.mihkap464.workers.dev';
const KEYS = 'tesseract.online'; // room code -> the secret that holds your seat, in this browser only

const loadKeys = () => { try { return JSON.parse(localStorage.getItem(KEYS)) || {}; } catch { return {}; } };
function saveKey(code, token) {
  const all = Object.entries({ ...loadKeys(), [code]: token }).slice(-20);
  try { localStorage.setItem(KEYS, JSON.stringify(Object.fromEntries(all))); } catch { /* private mode or full */ }
}
export const forgetKeys = () => { try { localStorage.removeItem(KEYS); } catch { /* ignore */ } };
// what someone typed or pasted: a code ("ABC 234") or the whole link
export const readCode = (text) => {
  const c = (text.match(/[#&]game=([a-z0-9]+)/i)?.[1] ?? text).toLowerCase().replace(/[^a-z0-9]/g, '');
  return c.length === 6 ? c : null;
};

export async function createGame(tc, side) {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), 12000);
  try {
    const r = await fetch(SERVER + '/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tc, side }), signal: stop.signal });
    if (r.status === 429) return { error: 'You made a lot of games just now. Wait a minute and try again.' };
    if (!r.ok) return { error: 'The game server had a problem. Try again in a moment.' };
    const { code, token } = await r.json();
    saveKey(code, token);
    return { code };
  } catch { return { error: 'Could not reach the game server. Check your connection and try again.' }; }
  finally { clearTimeout(t); }
}

export const net = { code: null, state: 'off', on: null }; // state: off, connecting, on, full, gone, elsewhere
let ws = null, tries = 0, retry = 0, heard = 0;
const set = (state) => { if (net.state !== state) { net.state = state; net.on?.({ t: 'net' }); } };

export function connect(code) {
  disconnect();
  net.code = code; tries = 0;
  open();
}
function open() {
  clearTimeout(retry);
  set('connecting');
  const sock = (ws = new WebSocket(`${SERVER.replace(/^http/, 'ws')}/room/${net.code}`));
  heard = Date.now();
  sock.onopen = () => { heard = Date.now(); sock.send(JSON.stringify({ t: 'join', token: loadKeys()[net.code] })); };
  sock.onmessage = (e) => {
    if (sock !== ws) return;
    heard = Date.now();
    if (e.data === 'pong') return;
    const m = JSON.parse(e.data);
    if (m.t === 'seat') return saveKey(net.code, m.token);
    if (m.t === 'state') { m.first = net.state !== 'on'; tries = 0; net.state = 'on'; }
    net.on?.(m);
  };
  sock.onclose = (e) => {
    if (sock !== ws) return;
    ws = null;
    const end = { 4001: 'elsewhere', 4003: 'full', 4004: 'gone' }[e.code];
    if (end) return set(end);
    set('connecting');
    retry = setTimeout(open, Math.min(10000, 500 * 2 ** tries++));
  };
}
export function disconnect() {
  clearTimeout(retry);
  const old = ws;
  ws = null; net.code = null; net.state = 'off';
  old?.close(1000);
}
export function send(msg) {
  if (net.state !== 'on' || ws?.readyState !== 1) return false;
  ws.send(JSON.stringify(msg));
  return true;
}
// a dead connection often gives no sign at all: ask every 20 s, and start over if nothing comes back
function check() {
  if (!ws || ws.readyState > 1) return;
  if (Date.now() - heard > 32000) { const old = ws; ws = null; old.close(); open(); return; }
  if (ws.readyState === 1) ws.send('ping');
}
setInterval(check, 20000);
// back from sleep, another app or a tunnel: reconnect now instead of waiting for the next try
const wake = () => {
  if (document.hidden || net.state !== 'connecting' && net.state !== 'on') return;
  if (!ws) { tries = 0; open(); } else check();
};
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);
