// Tesseract in the browser: board, game rules (via the engine's own move generator), and the engine worker.

const FILES = 'abcdefgh';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Ten levels. 1–9 are capped inside the engine (depth or node limits plus evaluation noise); 10 is full strength.
// `elo`: rough ratings from 80-game matches per level against Stockfish with UCI_Elo (fast games); level 10 = full strength.
const LEVELS = [
  { n: 1, ms: 700, elo: 900 },
  { n: 2, ms: 700, elo: 1100 },
  { n: 3, ms: 800, elo: 1200 },
  { n: 4, ms: 900, elo: 1300 },
  { n: 5, ms: 1000, elo: 1500 },
  { n: 6, ms: 1000, elo: 1800 },
  { n: 7, ms: 1200, elo: 2200 },
  { n: 8, ms: 1500, elo: 2500 },
  { n: 9, ms: 2000, elo: 2700 },
  { n: 10, ms: 2500, elo: 3200 },
];

const THEMES = [
  { id: 'slate', name: 'Slate', light: '#c9ced6', dark: '#6b7380' },
  { id: 'night', name: 'Night', light: '#565d6a', dark: '#2f343d' },
  { id: 'blue', name: 'Blue', light: '#dee3e6', dark: '#8ca2ad' },
  { id: 'signal', name: 'Signal', light: '#e6ebf3', dark: '#3f72c4' },
  { id: 'green', name: 'Green', light: '#eeeed2', dark: '#769656' },
  { id: 'wood', name: 'Wood', light: '#f0d9b5', dark: '#b58863' },
];

const SETS = [
  { id: 'cburnett', name: 'Classic' },
  { id: 'merida', name: 'Merida' },
  { id: 'chessnut', name: 'Chessnut' },
  { id: 'spatial', name: 'Spatial' },
  { id: 'celtic', name: 'Celtic' },
  { id: 'fantasy', name: 'Fantasy' },
  { id: 'rhosgfx', name: 'Pixel' },
];

import { net, connect, disconnect, send as netSend, createGame, readCode, forgetKeys } from './online.js?v=1';
const $ = (id) => document.getElementById(id);
const els = {
  board: $('board'), levels: $('levels'), lvlOut: $('lvl-out'), side: $('side'), status: $('status'), statusText: $('status-text'),
  movelist: $('movelist'), movesEmpty: $('moves-empty'), moves: $('moves'), evalbar: $('evalbar'),
  themes: $('themes'), sets: $('sets'), coords: $('coords'), sound: $('sound'),
};


// ---------- settings + saved state ----------
const SAVE_KEY = 'tesseract.v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { return {}; } })();
const settings = {
  level: saved.level ?? 10, side: saved.side ?? 'w', theme: saved.theme ?? 'slate', set: saved.set ?? 'cburnett',
  coords: saved.coords ?? true, sound: saved.sound ?? true, showEval: saved.showEval ?? false,
  ideas: saved.showIdeas ?? false, lines: saved.lines ?? 3, ideasWho: saved.ideasWho ?? 'tesseract', strength: saved.ideaStrength ?? 'full', aStrength: saved.aStrength ?? 'full',
  opp: saved.opp ?? 'engine', friend: saved.friend ?? (saved.game?.opp === 'human' ? 'here' : 'online'), tc: saved.tc ?? '0', pr: saved.pr ?? 1200, prn: saved.prn ?? 0,
};
const TCS = ['0', '1+0', '3+2', '5+0', '10+0', '10+5', '15+10', '30+0'];
const tcOf = (id) => { if (id === '0') return null; const [m, i] = id.split('+').map(Number); return { base: m * 60000, inc: i * 1000 }; };
const tcName = (id) => (id === '0' ? 'Unlimited' : `${id.split('+')[0]} min + ${id.split('+')[1]} s`);

// game: the current game. start = FEN of a set-up position, or null for the normal start.
// opp: 'engine' (against Tesseract), 'clone' (against the bot that plays like Mihir) or 'human' (two people on this device). clock: ms left; tc: null = untimed.
const game = { start: null, moves: [], user: 'w', level: settings.level, result: null, seed: Math.floor(Math.random() * 2e9), opp: 'engine', tc: null, clock: null };
if (saved.game && Array.isArray(saved.game.moves)) Object.assign(game, saved.game);
game.turnStart = Date.now(); // time away from the page is not charged
// ana: the analysis board. main = the game being studied (the reviewed line); moves = the line on the board
// (the game, or a side line that left it); ply = how many of `moves` are on the board.
// you = the side you played in it (null if unknown), src = where the game is from; both feed Your mistakes.
const ana = { start: null, main: [], moves: [], ply: 0, review: null, you: null, src: '' };
if (saved.ana && Array.isArray(saved.ana.moves)) Object.assign(ana, saved.ana);
if (!Array.isArray(ana.main)) ana.main = [];
const ed = { board: {}, turn: 'w', castling: 'KQkq', tool: 'wP' };
// pz: puzzles
const pz = { list: null, cur: null, idx: -1, moves: [], state: 'idle', failed: false, hint: false, busy: false };
const PZ_KEY = 'tesseract.pz';
const HIST_KEY = 'tesseract.games';
const MIS_KEY = 'tesseract.mistakes';
const pzSeen = (() => { try { return new Set(JSON.parse(localStorage.getItem(PZ_KEY)) || []); } catch { return new Set(); } })();
let mode = ['play', 'analysis', 'editor', 'puzzle'].includes(saved.mode) ? saved.mode : 'play';
let flipped = false;
let look = null; // Play: how many moves are shown while looking back through the game; null = the live position
let resetting = false; // set by Reset everything so nothing saves again before the reload
const persist = () => {
  if (resetting) return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ ...settings, ideaStrength: settings.strength, strength: undefined, showIdeas: settings.ideas, ideas: undefined, game: { ...game, _sans: undefined }, ana, mode: mode === 'editor' ? 'play' : mode }));
  } catch { /* private mode or full */ }
};

// ---------- rules (a second engine instance on the main thread, used only for move generation) ----------
let rulesMod = null;
const rulesCache = new Map();
const posCmd = (start, moves) => (start ? 'fen ' + start : 'startpos') + (moves.length ? ' moves ' + moves.join(' ') : '');
function rules(start, moves) {
  const key = posCmd(start, moves);
  if (rulesCache.has(key)) return rulesCache.get(key);
  if (rulesCache.size > 20000) rulesCache.clear();
  const r = JSON.parse(rulesMod.ccall('web_rules', 'string', ['string'], [key]));
  rulesCache.set(key, r);
  return r;
}
const fenOf = (start, moves) => (rulesMod ? rules(start, moves).fen : start || START);
const turnAt = (start, moves) => fenOf(start, moves).split(' ')[1];
const sameLine = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };

function parseFen(fen) {
  const [placement, turn, castling, ep, half, full] = fen.split(' ');
  const board = {};
  placement.split('/').forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += +ch;
      else { board[FILES[f] + (8 - i)] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase(); f++; }
    }
  });
  return { board, turn, castling, ep, half: +half || 0, full: +full || 1 };
}

function toSan(before, uci, after) {
  const pos = parseFen(before.fen);
  const from = uci.slice(0, 2), to = uci.slice(2, 4), promo = uci[4];
  const pc = pos.board[from];
  if (!pc) return uci; // malformed input: show the raw move instead of crashing
  const type = pc[1];
  let san;
  if (type === 'K' && Math.abs(FILES.indexOf(from[0]) - FILES.indexOf(to[0])) === 2) {
    san = to[0] === 'g' ? 'O-O' : 'O-O-O';
  } else {
    const capture = !!pos.board[to] || (type === 'P' && from[0] !== to[0]);
    if (type === 'P') {
      san = (capture ? from[0] + 'x' : '') + to + (promo ? '=' + promo.toUpperCase() : '');
    } else {
      const rivals = before.moves.filter((m) => m !== uci && m.slice(2, 4) === to && pos.board[m.slice(0, 2)] === pc);
      let dis = '';
      if (rivals.length) {
        const sameFile = rivals.some((m) => m[0] === from[0]);
        const sameRank = rivals.some((m) => m[1] === from[1]);
        dis = !sameFile ? from[0] : !sameRank ? from[1] : from;
      }
      san = type + dis + (capture ? 'x' : '') + to;
    }
  }
  if (after && after.check) san += after.moves.length ? '+' : '#';
  return san;
}
const sanAt = (start, moves, i) => toSan(rules(start, moves.slice(0, i)), moves[i], rules(start, moves.slice(0, i + 1)));
const sanList = (start, moves) => moves.map((m, i) => sanAt(start, moves, i));

// "1. e4 e5 2. Nf3" (or "3... Nf6" when the position starts with Black to move)
function numbered(fen, sans) {
  const p = parseFen(fen);
  let n = p.full, black = p.turn === 'b';
  const out = [];
  sans.forEach((s, i) => {
    if (!black) out.push(`${n}. ${s}`);
    else { out.push(i === 0 ? `${n}... ${s}` : s); n++; }
    black = !black;
  });
  return out.join(' ');
}
// label of move i in a line: "12." or "12..."
function moveNo(start, i) {
  const p = parseFen(start || START);
  const k = i + (p.turn === 'b' ? 1 : 0);
  return `${p.full + Math.floor(k / 2)}${k % 2 === 0 ? '.' : '...'}`;
}

function outcome(start, moves) {
  const r = rules(start, moves);
  const turn = r.fen.split(' ')[1];
  if (!r.moves.length) return r.check ? { winner: turn === 'w' ? 'b' : 'w', why: 'checkmate' } : { winner: null, why: 'stalemate' };
  if (r.insufficient) return { winner: null, why: 'insufficient material' };
  if (+r.fen.split(' ')[4] >= 100) return { winner: null, why: 'the fifty-move rule' };
  const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
  const k = key(r.fen);
  let count = 0;
  for (let i = moves.length; i >= 0; i -= 2) if (key(rules(start, moves.slice(0, i)).fen) === k) count++;
  if (count >= 3) return { winner: null, why: 'threefold repetition' };
  return null;
}

// ---------- PGN / FEN reading ----------
// why a FEN can't be used, or null if it is fine. Checked before the engine sees it: it assumes legal positions.
function fenProblem(fen) {
  const [placement, turn] = fen.split(' ');
  const rows = placement.split('/');
  const width = (row) => [...row].reduce((n, ch) => n + (/[1-8]/.test(ch) ? +ch : 1), 0);
  if (rows.length !== 8 || !/^[pnbrqkPNBRQK1-8/]+$/.test(placement) || rows.some((r) => width(r) !== 8) || !/^[wb]$/.test(turn)) return 'That FEN could not be read.';
  if (placement.split('K').length !== 2 || placement.split('k').length !== 2) return 'Not a legal position: each side needs exactly one king.';
  if (placement.replace(/[^a-z]/gi, '').length > 32) return 'Not a legal position: too many pieces.';
  if (/[pP]/.test(rows[0] + rows[7])) return 'Not a legal position: pawns cannot stand on the first or last rank.';
  if (rules([placement, turn === 'w' ? 'b' : 'w', '- - 0 1'].join(' '), []).check) return `Not a legal position: ${turn === 'w' ? 'Black' : 'White'} is in check, but it is ${turn === 'w' ? "White's" : "Black's"} move.`;
  return null;
}
// a FEN whose en passant square cannot be right (no pawn just moved past it) loses that square; the rest is kept
function cleanFen(fen) {
  const f = fen.trim().split(/\s+/), ep = f[3] || '-';
  if (ep === '-') return f.join(' ');
  const w = f[1] === 'w', board = parseFen(fen).board, at = (r) => board[ep[0] + r];
  const good = /^[a-h][36]$/.test(ep) && ep[1] === (w ? '6' : '3') && !at(ep[1]) && !at(w ? 7 : 2) && at(w ? 5 : 4) === (w ? 'bP' : 'wP');
  if (!good) f[3] = '-';
  return f.join(' ');
}
const FIGURINES = { '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♙': '', '♚': 'K', '♛': 'Q', '♜': 'R', '♝': 'B', '♞': 'N', '♟': '' };
// moves written with more detail than needed ("Ng1f3", "e2-e4", "ed5"): accepted when only one legal move fits
function looseMove(r, tok) {
  const m = tok.match(/^([KQRBN]?)([a-h]?[1-8]?)[x:-]?([a-h][1-8])=?([QRBN])?$/);
  if (!m) return null;
  const board = parseFen(r.fen).board;
  const fits = r.moves.filter((u) => board[u.slice(0, 2)][1] === (m[1] || 'P') && u.slice(0, 2).includes(m[2]) && u.slice(2, 4) === m[3] && (u[4] || '') === (m[4] || '').toLowerCase());
  return fits.length === 1 ? fits[0] : null;
}
function readGame(text) {
  text = text.trim();
  if (!text) return { error: 'Paste a PGN or a FEN first.' };
  // a bare FEN
  if (/^[pnbrqkPNBRQK1-8]+(\/[pnbrqkPNBRQK1-8]+){7}(\s|$)/.test(text)) {
    const f = text.split(/\s+/);
    const fen = cleanFen([f[0], f[1] || 'w', f[2] || '-', f[3] || '-', f[4] || '0', f[5] || '1'].join(' '));
    const problem = fenProblem(fen);
    return problem ? { error: problem } : { start: fen === START ? null : fen, moves: [] };
  }
  // a file with several games: read the first one
  const games = text.split(/(?=^\s*\[Event\s)/m).filter((g) => g.trim());
  text = games[0];
  let start = null;
  const fenTag = text.match(/\[FEN\s+"([^"]+)"\]/i);
  if (fenTag) { start = fenTag[1].trim(); if (fenProblem(start)) return { error: 'The FEN in that PGN is not a legal position.' }; start = cleanFen(start); if (start === START) start = null; }
  let body = text.replace(/\[[^\]]*\]/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  let prev;
  do { prev = body; body = body.replace(/\([^()]*\)/g, ' '); } while (body !== prev);
  body = body.replace(/[♔-♟]/g, (ch) => FIGURINES[ch]).replace(/\uFE0E|\uFE0F/g, '').replace(/…/g, '...').replace(/[‐-―−]/g, '-').replace(/\be\.\s?p\.?/g, ' ');
  body = body.replace(/\$\d+/g, ' ').replace(/(^|\s)\d+\s*\.[\s.]*/g, ' ').replace(/(^|\s)(1-0|0-1|1\/2-1\/2|\*)(?=\s|$)/g, ' ');
  const toks = body.split(/\s+/).filter(Boolean);
  const norm = (s) => s.replace(/[+#!?]/g, '').replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O').replace(/^([a-h][18])([QRBN])$/, '$1=$2').replace(/^([a-h]x[a-h][18])([QRBN])$/, '$1=$2');
  const moves = [];
  for (const tok of toks) {
    const r = rules(start, moves);
    let mv = null;
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(tok) && r.moves.includes(tok)) mv = tok;
    else {
      const want = norm(tok);
      mv = r.moves.find((u) => toSan(r, u, null) === want) || looseMove(r, want);
    }
    if (!mv) return moves.length ? { start, moves, warning: `Stopped at "${tok}" (move ${moves.length + 1}): not a legal move there.` } : { error: `Could not read "${tok}" as a move.` };
    moves.push(mv);
  }
  if (!moves.length && !start) return { error: 'No moves found in that text.' };
  return { start, moves, note: games.length > 1 ? `That text has ${games.length} games: this is the first.` : '' };
}

// what is on the board right now
function view() {
  if (mode === 'analysis') return { start: ana.start, moves: ana.moves.slice(0, ana.ply) };
  if (mode === 'puzzle') return pz.cur ? { start: pz.cur.fen, moves: pz.moves } : { start: null, moves: [] };
  return { start: game.start, moves: look === null ? game.moves : game.moves.slice(0, look) };
}

// ---------- game engine worker ----------
// Processor cores for full strength: half of them, up to four. Phones and small devices keep the one-core engine (battery, memory).
const CORES = matchMedia('(pointer: coarse)').matches || (navigator.deviceMemory || 8) < 4 ? 0 : Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
const engineUrl = (threads) => '/js/engine-worker.js?v=2' + (threads ? '&threads=' + threads : '');
// pd: full-strength Tesseract thinks on while you do, about the reply it expects. That fills its memory, so its
// next move starts from what it already knows. Only with the multi-core engine: the other one can't be stopped.
const pd = { threads: 0, now: 0, on: false, busy: false, skip: 0, timer: 0 }; // threads: 0 = one-core engine; busy: a search is running; skip: "bestmove" answers to ignore
const PONDER_MS = 12000; // then it rests, so a long think doesn't keep the fans running
let engineName = 'Tesseract'; // the engine gives its own name and version when it starts
let worker = null, engineReady = false, thinking = false, thinkStart = 0, thinkToken = 0;
function startWorker() {
  if (worker) worker.terminate();
  engineReady = false; thinking = false;
  clearTimeout(pd.timer); Object.assign(pd, { threads: 0, now: 0, on: false, busy: false, skip: 0 });
  worker = new Worker(engineUrl(CORES));
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { engineReady = true; pd.threads = pd.now = m.threads || 0; send('uci'); maybeEngineMove(); render(); }
    else if (m.type === 'line') onEngineLine(m.line);
  };
  worker.onerror = () => setStatus('The engine could not start in this browser.', '');
}
const send = (cmd) => worker.postMessage(cmd);
// drop the search that is running: its answer is no longer wanted
function dropSearch() {
  if (!pd.threads) return startWorker(); // can't be interrupted: start over
  if (!pd.busy) return; // it already answered
  send('stop'); pd.skip++; pd.busy = false;
}
function startPonder(reply) {
  if (!pd.threads || !vsTess() || game.level !== 10 || game.result || mode !== 'play' || document.hidden || ideasVisible() || evalShown()) return;
  if (!rules(game.start, game.moves).moves.includes(reply)) return;
  send('position ' + posCmd(game.start, game.moves.concat(reply)));
  send('go infinite');
  pd.on = pd.busy = true;
  pd.timer = setTimeout(stopPonder, PONDER_MS);
}
function stopPonder() {
  if (!pd.on) return;
  clearTimeout(pd.timer);
  pd.on = false;
  dropSearch();
}

let lastInfo = null;
function parseScore(line) {
  const cp = line.match(/ score cp (-?\d+)/), mate = line.match(/ score mate (-?\d+)/);
  return { cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null };
}
function onEngineLine(line) {
  if (line.startsWith('id name ')) { engineName = line.slice(8).trim(); return; }
  if (pd.on || pd.skip) { if (pd.skip && line.startsWith('bestmove')) pd.skip--; return; } // not about the move being waited for
  if (line.startsWith('info depth')) {
    const d = line.match(/ depth (\d+)/);
    lastInfo = { depth: d ? +d[1] : 0, ...parseScore(line) };
    if (thinking && vsTess() && mode === 'play') setStatus(`Tesseract is thinking · depth ${lastInfo.depth}`, 'thinking');
  } else if (line.startsWith('bestmove')) {
    const [, best, , reply] = line.split(' ');
    pd.busy = false;
    const token = thinkToken;
    const wait = Math.max(0, 450 - (performance.now() - thinkStart)); // never answer instantly
    setTimeout(() => {
      if (token !== thinkToken || !thinking) return;
      thinking = false;
      if (best && best !== '0000') play(best);
      if (reply && !premove) startPonder(reply);
      if (premove) setTimeout(runPremove, 60); // brief pause so the engine's move is seen
    }, game.tc ? 0 : wait);
  }
}

const engineColor = () => (game.user === 'w' ? 'b' : 'w');
const vsEngine = () => game.opp !== 'human'; // you play one side: against a bot, or a friend online
const vsClone = () => game.opp === 'clone';
const vsTess = () => game.opp === 'engine';
const online = () => game.opp === 'online';
const netLive = () => online() && !!game.code && !!game.live && !game.result; // an online game is being played
const oppName = () => (vsClone() ? 'Mihir' : online() ? 'Your friend' : 'Tesseract');

// ---------- Mihir's clone: a bot that predicts his moves (its own worker, downloaded only when first used) ----------
const CLONE_V = 2; // bump when anything in /clone/ changes
const clone = { worker: null, state: 'off', got: 0, total: 0, id: 0, calls: new Map() }; // state: off, loading, ready, error
function askClone(start, moves, done, failed) {
  if (!clone.worker) {
    clone.worker = new Worker(`/clone/worker.js?v=${CLONE_V}`);
    clone.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { clone.got = m.got; clone.total = m.total; cloneChanged(); return; }
      if (m.type === 'ready') { clone.state = 'ready'; cloneChanged(); return; }
      const call = clone.calls.get(m.id);
      clone.calls.delete(m.id);
      if (m.type === 'error') { clone.state = 'error'; call?.failed(); cloneChanged(); }
      else call?.done(m);
    };
    clone.worker.onerror = () => { // the worker itself could not start
      const calls = [...clone.calls.values()];
      clone.calls.clear(); clone.worker.terminate(); clone.worker = null; clone.state = 'error';
      calls.forEach((c) => c.failed());
      cloneChanged();
    };
  }
  if (clone.state !== 'ready') { if (clone.state !== 'loading') clone.got = 0; clone.state = 'loading'; }
  clone.calls.set(++clone.id, { done, failed });
  clone.worker.postMessage({ id: clone.id, start, moves });
}
function cloneChanged() {
  renderStatus();
  if (mihirIdeas()) renderIdeas();
}
const cloneLoadText = () => `Downloading Mihir${clone.total ? ` · ${Math.round(clone.got / 1e6)} of ${Math.round(clone.total / 1e6)} MB` : '…'}`;
// draw one of his likely moves: always playing the top one would be steadier than the real player
function drawMove(list) {
  let x = Math.random() * list.reduce((a, [, p]) => a + p, 0);
  for (const [m, p] of list) if ((x -= p) <= 0) return m;
  return list[0][0];
}
function cloneMove() {
  const token = thinkToken;
  askClone(game.start, game.moves.slice(), (r) => {
    if (token !== thinkToken || !thinking) return;
    const pause = game.tc ? Math.min(900, clockLeft(engineColor()) / 40) : 600 + Math.random() * 700;
    setTimeout(() => {
      if (token !== thinkToken || !thinking) return;
      thinking = false;
      play(drawMove(r.list));
      if (premove) setTimeout(runPremove, 60);
    }, Math.max(0, pause - (performance.now() - thinkStart)));
  }, () => { if (token === thinkToken) { thinking = false; render(); } });
}

function maybeEngineMove() {
  if (!vsEngine() || online() || (!engineReady && !vsClone()) || thinking || game.result || !rulesMod) return;
  if (turnAt(game.start, game.moves) !== engineColor()) return;
  stopPonder();
  thinking = true; thinkStart = performance.now(); thinkToken++; lastInfo = null;
  if (vsClone()) { cloneMove(); render(); return; }
  const lv = LEVELS[game.level - 1];
  const cores = game.level === 10 ? pd.threads : 1; // the lower levels are limited by depth or positions: more cores would change them
  if (pd.threads && pd.now !== cores) { pd.now = cores; send(`setoption name Threads value ${cores}`); }
  send('setoption name MultiPV value 1');
  send(`setoption name WebLevel value ${game.level}`);
  send(`setoption name NoiseSeed value ${game.seed}`);
  send('position ' + posCmd(game.start, game.moves));
  if (game.tc && game.clock) {
    const me = engineColor(), left = clockLeft(me);
    if (game.level === 10) send(`go wtime ${Math.round(clockLeft('w'))} btime ${Math.round(clockLeft('b'))} winc ${game.tc.inc} binc ${game.tc.inc}`);
    else send(`go movetime ${Math.max(60, Math.min(lv.ms, Math.round(left / 40 + game.tc.inc * 0.7)))}`);
  } else send(`go movetime ${lv.ms}`);
  pd.busy = true;
  render();
}

// ---------- ideas: Tesseract's best lines for the position on the board (its own worker) ----------
const ideas = { worker: null, threads: 0, now: 0, ready: false, busy: false, key: null, want: null, lines: [], depth: 0, fen: null, start: null, moves: [] };
function startIdeasWorker() {
  if (ideas.worker) ideas.worker.terminate();
  ideas.ready = false; ideas.busy = false; ideas.key = null;
  ideas.worker = new Worker(engineUrl(CORES));
  ideas.worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { ideas.ready = true; ideas.threads = ideas.now = m.threads || 0; runIdeas(); }
    else if (m.type === 'line') onIdeasLine(m.line);
  };
}
// end the search that is running; the next one starts as soon as it has stopped
function haltIdeas() {
  if (!ideas.threads) return startIdeasWorker(); // the one-core engine can't be interrupted: restart it
  ideas.key = null;
  ideas.worker.postMessage('stop');
}
const ideasVisible = () => mode === 'analysis' || (mode === 'play' && settings.ideas && !netLive()); // no engine help against a friend
const mihirIdeas = () => settings.ideasWho === 'mihir' && ideasVisible();
const strengthSetting = () => (mode === 'analysis' ? settings.aStrength : vsTess() ? settings.strength : 'full');
const ideasLevel = () => (strengthSetting() === 'full' ? 10 : mode === 'play' ? game.level : settings.level);
function requestIdeas() {
  if (!rulesMod) return;
  $('ideas').hidden = !ideasVisible();
  if (!ideasVisible()) { ideas.want = null; if (ideas.busy) haltIdeas(); return; } // stop a search nobody sees
  const v = view();
  if (mihirIdeas()) return requestMihirIdeas(v);
  const want = posCmd(v.start, v.moves) + '|' + settings.lines + '|' + ideasLevel() + '|' + mode;
  if (want === ideas.want) { renderIdeas(); return; }
  ideas.want = want;
  ideas.start = v.start; ideas.moves = v.moves.slice(); ideas.fen = fenOf(v.start, v.moves);
  ideas.lines = []; ideas.depth = 0;
  renderIdeas();
  if (ideas.busy) haltIdeas();
  else { ideas.key = null; runIdeas(); } // results were cleared, so always search again
}
// the same panel and arrows, but showing what Mihir would play instead of the best moves
function requestMihirIdeas(v) {
  const want = posCmd(v.start, v.moves) + '|mihir';
  if (want === ideas.want) { renderIdeas(); return; }
  if (ideas.busy) haltIdeas();
  ideas.want = want;
  ideas.start = v.start; ideas.moves = v.moves.slice(); ideas.fen = fenOf(v.start, v.moves);
  ideas.lines = []; ideas.depth = 0; ideas.source = null;
  renderIdeas();
  if (!rules(v.start, v.moves).moves.length) return;
  askClone(v.start, ideas.moves, (r) => {
    if (ideas.want !== want) return;
    ideas.lines = r.list.map(([m, p]) => ({ p, pv: [m] }));
    ideas.source = r.source;
    scheduleIdeasRender();
  }, () => { if (ideas.want === want) renderIdeas(); });
}
function renderMihirIdeas(list) {
  if (clone.state === 'error') {
    list.innerHTML = '<li class="idea-note">Mihir could not be downloaded. <button type="button" class="link">Try again</button></li>';
    list.querySelector('button').onclick = () => { ideas.want = null; requestIdeas(); };
    return;
  }
  if (!ideas.lines.length) { list.innerHTML = '<li class="idea-note"></li>'; list.firstChild.textContent = clone.state === 'ready' ? 'Thinking…' : cloneLoadText(); return; }
  ideas.lines.slice(0, settings.lines).forEach((l, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="ev${i === 0 ? ' mihir' : ''}"></span><span class="pv"></span>`;
    li.querySelector('.ev').textContent = l.p < 0.01 ? '<1%' : Math.round(l.p * 100) + '%';
    li.querySelector('.pv').textContent = numbered(ideas.fen, pvSan(ideas.start, ideas.moves, l.pv));
    if (mode === 'analysis') {
      li.tabIndex = 0; li.classList.add('click');
      li.title = 'Play this move';
      li.onclick = () => anaPlay(l.pv[0]);
      li.onkeydown = (e) => { if (e.key === 'Enter') anaPlay(l.pv[0]); };
    }
    list.appendChild(li);
  });
  const foot = document.createElement('li');
  foot.className = 'idea-note';
  foot.textContent = ideas.source === 'book' ? 'From Mihir\'s own games in this position. Recent games count more.' : 'How likely Mihir is to play each move. Not always the best move.';
  list.appendChild(foot);
}
function runIdeas() {
  if (mihirIdeas() || !ideas.ready || !ideas.want || ideas.busy || ideas.key === ideas.want) return;
  ideas.key = ideas.want;
  const r = rules(ideas.start, ideas.moves);
  if (!r.moves.length) { renderIdeas(); renderShapes(); return; }
  const lvl = ideasLevel();
  const ms = lvl < 10 ? LEVELS[lvl - 1].ms : mode === 'analysis' ? 6000 : 2500;
  ideas.busy = true;
  const w = ideas.worker, cores = lvl === 10 && mode === 'analysis' ? ideas.threads : 1; // while playing, the opponent needs the cores
  if (ideas.threads && ideas.now !== cores) { ideas.now = cores; w.postMessage(`setoption name Threads value ${cores}`); }
  w.postMessage(`setoption name MultiPV value ${settings.lines}`);
  w.postMessage(`setoption name WebLevel value ${lvl}`);
  w.postMessage(`setoption name NoiseSeed value ${game.seed}`);
  w.postMessage('position ' + posCmd(ideas.start, ideas.moves));
  w.postMessage(`go movetime ${ms}`);
}
function onIdeasLine(line) {
  if (line.startsWith('info depth') && line.includes(' pv ')) {
    if (!ideas.key || ideas.key !== ideas.want) return; // still about the last position
    const d = +(line.match(/ depth (\d+)/) || [0, 0])[1];
    const k = +(line.match(/ multipv (\d+)/) || [0, 1])[1];
    const pv = line.split(' pv ')[1].trim().split(' ');
    ideas.lines[k - 1] = { depth: d, ...parseScore(line), pv };
    ideas.depth = d;
    if (k === 1 && evalFromIdeas() && ideas.want === evalWantIdeas()) updateEval(ideas.lines[0], ideas.fen.split(' ')[1]);
    scheduleIdeasRender();
  } else if (line.startsWith('bestmove')) {
    ideas.busy = false;
    // a finished full-strength search also answers the eval bar for this position
    if (ideas.key === ideas.want && ideas.lines[0] && ideas.want && ideas.want.split('|')[2] === '10') evalw.cache.set(posCmd(ideas.start, ideas.moves), ideas.lines[0]);
    scheduleIdeasRender();
    if (ideas.want && ideas.want !== ideas.key) runIdeas();
  }
}
let ideasRaf = 0;
function scheduleIdeasRender() {
  if (ideasRaf) return;
  ideasRaf = requestAnimationFrame(() => { ideasRaf = 0; renderIdeas(); renderShapes(); });
}
function fmtScore(l, turn) {
  if (l.mate !== null) { const m = turn === 'w' ? l.mate : -l.mate; return (m > 0 ? '#' : '#-') + Math.abs(m); }
  const v = (turn === 'w' ? l.cp : -l.cp) / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}
function pvSan(start, moves, pv, max = 12) {
  const seq = moves.slice(), out = [];
  for (const m of pv.slice(0, max)) {
    const before = rules(start, seq);
    if (!before.moves.includes(m)) break;
    seq.push(m);
    out.push(toSan(before, m, rules(start, seq)));
  }
  return out;
}
function renderIdeas() {
  const box = $('ideas');
  if (box.hidden || mode === 'editor' || mode === 'puzzle') return;
  const list = $('ideas-list');
  list.innerHTML = '';
  const lvl = ideasLevel();
  $('ideas-off').hidden = mode !== 'play';
  const him = mihirIdeas();
  $('strength').hidden = him || (mode === 'play' && !vsTess());
  box.querySelectorAll('#who button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.who === settings.ideasWho)));
  box.querySelector('[data-s="level"]').textContent = mode === 'play' ? `Level ${game.level} (your game)` : `Level ${settings.level}`;
  box.querySelectorAll('#strength button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === strengthSetting())));
  box.querySelectorAll('#lines button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.n === settings.lines)));
  if (!rulesMod || ideas.fen === null) return;
  const r = rules(ideas.start, ideas.moves);
  if (!r.moves.length) { list.innerHTML = '<li class="idea-note">No moves: the game is over in this position.</li>'; return; }
  if (him) return renderMihirIdeas(list);
  const turn = ideas.fen.split(' ')[1];
  const lines = ideas.lines.filter(Boolean);
  if (!lines.length) { list.innerHTML = `<li class="idea-note">Thinking${lvl < 10 ? ` at level ${lvl}` : ''}…</li>`; return; }
  lines.forEach((l, i) => {
    const li = document.createElement('li');
    const sans = pvSan(ideas.start, ideas.moves, l.pv);
    li.innerHTML = `<span class="ev${i === 0 ? ' best' : ''}">${fmtScore(l, turn)}</span><span class="pv"></span>`;
    li.querySelector('.pv').textContent = numbered(ideas.fen, sans);
    if (mode === 'analysis') {
      li.tabIndex = 0; li.classList.add('click');
      li.title = 'Play this move';
      li.onclick = () => anaPlay(l.pv[0]);
      li.onkeydown = (e) => { if (e.key === 'Enter') anaPlay(l.pv[0]); };
    }
    list.appendChild(li);
  });
  const foot = document.createElement('li');
  foot.className = 'idea-note';
  foot.textContent = `Depth ${ideas.depth}${lvl < 10 ? ` · what level ${lvl} would play` : ''}${ideas.busy ? ' · thinking' : ''}`;
  list.appendChild(foot);
}

// ---------- game review: every position of the game, scored by full-strength Tesseract (its own worker) ----------
const REVIEW_MS = 800; // per position: deeper than before so the move labels match Lichess more often
// Several engines share the positions, so a review takes a fraction of the time. Half the cores: the rest of
// the page (and the computer) stays smooth. Fewer on devices with little memory.
const REVIEW_WORKERS = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2), (navigator.deviceMemory || 8) < 4 ? 2 : 4));
const rv = { workers: [], job: null };
const whiteScore = (s, turn) => {
  if (!s) return 0;
  const v = s.mate !== null ? (s.mate > 0 ? 10000 - s.mate : -10000 - s.mate) : s.cp;
  return turn === 'b' ? -v : v;
};
function stopReview() {
  rv.workers.forEach((w) => w.terminate());
  rv.workers = [];
  rv.job = null;
}
const lineKey = (start, moves) => posCmd(start, moves);
function startReview() {
  if (!rulesMod) return;
  // not the game you played any more (you changed moves on the board): its mistakes are not yours
  if (ana.main.length && !sameLine(ana.moves, ana.main, Math.max(ana.moves.length, ana.main.length))) ana.you = null;
  ana.main = ana.moves.slice();
  if (!ana.main.length) return;
  const key = lineKey(ana.start, ana.main);
  if (ana.review && ana.review.key === key && ana.review.done) { render(); return; }
  stopReview();
  const n = ana.main.length;
  ana.review = { key, evals: [], best: [], done: false };
  const job = rv.job = { key, todo: [], left: 0 };
  for (let i = 0; i <= n; i++) {
    const r = rules(ana.start, ana.main.slice(0, i));
    if (r.moves.length) { job.todo.push(i); continue; }
    // game over here: no search needed
    ana.review.evals[i] = r.check ? (r.fen.split(' ')[1] === 'w' ? -10000 : 10000) : 0;
    ana.review.best[i] = null;
  }
  job.left = job.todo.length;
  for (let k = Math.min(REVIEW_WORKERS, job.left); k > 0; k--) addReviewWorker(job);
  render();
}
function addReviewWorker(job) {
  const w = new Worker(engineUrl(0));
  let at = null, last = null;
  const next = () => { // one position at a time in order: tested as accurate as a single engine, runs of moves per engine were not
    last = null;
    at = job.todo.length ? job.todo.shift() : null;
    if (at === null) return;
    w.postMessage('position ' + posCmd(ana.start, ana.main.slice(0, at)));
    w.postMessage(`go movetime ${REVIEW_MS}`);
  };
  w.onerror = () => { // hand its position to the others
    w.terminate();
    if (rv.job !== job) return;
    rv.workers = rv.workers.filter((x) => x !== w);
    if (at !== null) job.todo.unshift(at);
    if (!rv.workers.length) { stopReview(); ana.review = null; render(); setStatus('The review could not run. Try again.', ''); }
    else if (at !== null) addReviewWorker(job);
  };
  w.onmessage = (e) => {
    if (rv.job !== job) return;
    // another game was opened meanwhile: drop this review
    if (!ana.review || ana.review.key !== job.key) return stopReview();
    const m = e.data;
    if (m.type === 'ready') { w.postMessage('setoption name MultiPV value 1'); w.postMessage('setoption name WebLevel value 10'); next(); return; }
    if (m.type !== 'line' || at === null) return;
    if (m.line.startsWith('info depth')) last = parseScore(m.line) || last;
    else if (m.line.startsWith('bestmove')) {
      ana.review.evals[at] = whiteScore(last, turnAt(ana.start, ana.main.slice(0, at)));
      ana.review.best[at] = m.line.split(' ')[1];
      if (--job.left === 0) return reviewDone();
      next();
      renderReview();
    }
  };
  rv.workers.push(w);
}
function reviewDone() {
  stopReview(); // frees their memory
  ana.review.done = true;
  if (ana.you) addMistakes(mistakesOf(ana.you));
  persist();
  render();
}
// Lichess's formulas: chance of winning from an evaluation, and how accurate a move was from the drop in it
const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp)))) - 1);
const CLS = { inaccuracy: { glyph: '?!', name: 'Inaccuracy' }, mistake: { glyph: '?', name: 'Mistake' }, blunder: { glyph: '??', name: 'Blunder' } };
function reviewMoves() {
  const r = ana.review;
  if (!r) return [];
  const out = [];
  for (let i = 0; i < ana.main.length; i++) {
    if (r.evals[i] === undefined || r.evals[i + 1] === undefined) break;
    const color = turnAt(ana.start, ana.main.slice(0, i));
    const sgn = color === 'w' ? 1 : -1;
    const drop = Math.max(0, winPct(sgn * r.evals[i]) - winPct(sgn * r.evals[i + 1]));
    const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669 + 1));
    const isBest = r.best[i] === ana.main[i];
    const cls = isBest ? null : drop >= 15 ? 'blunder' : drop >= 10 ? 'mistake' : drop >= 5 ? 'inaccuracy' : null;
    out.push({ color, drop, acc: isBest ? 100 : acc, cls, best: r.best[i] });
  }
  return out;
}
// Lichess's game accuracy: the average of (a) a mean weighted by how swingy the position was and
// (b) a harmonic mean, which a few very bad moves pull down hard. A plain average flatters blunders.
function gameAccuracy(mv) {
  const n = mv.length;
  const wp = ana.review.evals.slice(0, n + 1).map(winPct); // White's winning chances before each move and after the last
  const size = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const sd = (xs) => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };
  const windows = [];
  for (let k = 0; k < size - 2; k++) windows.push(wp.slice(0, size));
  for (let k = 0; k + size <= wp.length; k++) windows.push(wp.slice(k, k + size));
  const weights = windows.map((xs) => Math.min(12, Math.max(0.5, sd(xs))));
  const res = {};
  for (const c of ['w', 'b']) {
    const mine = mv.map((m, i) => [m.acc, weights[i] ?? 0.5, m.color]).filter((x) => x[2] === c);
    if (!mine.length) { res[c] = null; continue; }
    const weighted = mine.reduce((a, x) => a + x[0] * x[1], 0) / mine.reduce((a, x) => a + x[1], 0);
    const harmonic = mine.length / mine.reduce((a, x) => a + 1 / Math.max(1, x[0]), 0);
    res[c] = (weighted + harmonic) / 2;
  }
  return res;
}
function renderReview() {
  const box = $('review');
  const show = mode === 'analysis' && ana.review && ana.review.key === lineKey(ana.start, ana.main);
  box.hidden = !show;
  if (!show || !rulesMod) return; // rules engine not loaded yet: render() runs again once it is
  const r = ana.review, n = ana.main.length;
  const doneN = r.evals.filter((x) => x !== undefined).length;
  $('review-prog').textContent = r.done ? '' : `Tesseract is checking every move · ${Math.min(doneN, n + 1)} / ${n + 1}`;
  const bar = $('review-bar');
  bar.hidden = r.done;
  bar.querySelector('i').style.width = ((doneN / (n + 1)) * 100).toFixed(1) + '%';
  const mv = reviewMoves();
  const accs = gameAccuracy(mv);
  const sides = $('review-sides');
  sides.innerHTML = '';
  for (const c of ['w', 'b']) {
    const mine = mv.filter((m) => m.color === c);
    const acc = accs[c];
    const count = (k) => mine.filter((m) => m.cls === k).length;
    const name = !ana.you ? colorName(c) : c === ana.you ? 'You' : /Mihir/.test(ana.src) ? 'Mihir' : /friend/.test(ana.src) ? 'Your friend' : 'Tesseract';
    const d = document.createElement('div');
    d.className = 'side';
    d.innerHTML = `<span class="label">${name}</span><div class="acc">${acc === null ? '–' : acc.toFixed(1) + '%'}</div><span class="acc-l">accuracy</span>
      <ul><li><b class="c-inaccuracy">${count('inaccuracy')}</b> ${count('inaccuracy') === 1 ? 'inaccuracy' : 'inaccuracies'}</li><li><b class="c-mistake">${count('mistake')}</b> ${count('mistake') === 1 ? 'mistake' : 'mistakes'}</li><li><b class="c-blunder">${count('blunder')}</b> ${count('blunder') === 1 ? 'blunder' : 'blunders'}</li></ul>`;
    sides.appendChild(d);
  }
  // graph: White's winning chances through the game
  const g = $('graph');
  const pts = r.evals.map((v, i) => (v === undefined ? null : [n ? (i / n) * 100 : 0, 40 - (winPct(v) / 100) * 40])).filter(Boolean);
  let svg = '<rect x="0" y="0" width="100" height="40" fill="#2a2f39"/>';
  if (pts.length > 1) svg += `<polygon points="0,40 ${pts.map((p) => p.map((x) => x.toFixed(2)).join(',')).join(' ')} ${pts[pts.length - 1][0].toFixed(2)},40" fill="#e9edf2"/>`;
  svg += '<line x1="0" y1="20" x2="100" y2="20" stroke="#6b7380" stroke-width="0.3" stroke-dasharray="1 1"/>';
  mv.forEach((m, i) => { if (m.cls) svg += `<circle cx="${(((i + 1) / n) * 100).toFixed(2)}" cy="${(40 - (winPct(r.evals[i + 1]) / 100) * 40).toFixed(2)}" r="1" class="c-${m.cls}" fill="currentColor"/>`; });
  const onMain = sameLine(ana.moves, ana.main, ana.ply);
  if (onMain) svg += `<line x1="${n ? ((ana.ply / n) * 100).toFixed(2) : 0}" y1="0" x2="${n ? ((ana.ply / n) * 100).toFixed(2) : 0}" y2="40" stroke="#0070ff" stroke-width="0.6"/>`;
  g.innerHTML = svg;
  // practise the mistakes: yours if it is your game, otherwise either side's
  const fix = $('review-fix');
  fix.innerHTML = '';
  if (r.done) for (const c of ana.you ? [ana.you] : ['w', 'b']) {
    const items = mistakesOf(c);
    if (!items.length) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pill pill-accent';
    b.textContent = `Fix ${ana.you ? 'your' : colorName(c) + "'s"} ${items.length === 1 ? 'mistake' : `${items.length} mistakes`}`;
    b.onclick = () => practise(items);
    fix.appendChild(b);
  }
  // the note for the move just played
  const note = $('review-note');
  note.innerHTML = '';
  if (onMain && ana.ply > 0 && mv[ana.ply - 1]) {
    const i = ana.ply - 1, m = mv[i];
    const san = sanAt(ana.start, ana.main, i);
    const bestSan = m.best && m.best !== ana.main[i] ? toSan(rules(ana.start, ana.main.slice(0, i)), m.best, rules(ana.start, ana.main.slice(0, i).concat(m.best))) : null;
    const head = `${moveNo(ana.start, i)} ${san}${m.cls ? CLS[m.cls].glyph : ''}`;
    if (m.cls) {
      note.innerHTML = `<b class="c-${m.cls}"></b> <span></span>`;
      note.querySelector('b').textContent = `${head} ${CLS[m.cls].name}.`;
      note.querySelector('span').textContent = bestSan ? `Best was ${bestSan}.` : '';
      if (bestSan) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'link'; b.textContent = 'Show it';
        b.onclick = () => { ana.ply = i; anaPlay(m.best); };
        note.appendChild(b);
      }
    } else note.textContent = `${head} ${m.best === ana.main[i] ? 'Best move.' : 'Good move.'}`;
  }
}
$('graph').addEventListener('click', (e) => {
  if (!ana.main.length) return;
  const rect = $('graph').getBoundingClientRect();
  const ply = Math.round(((e.clientX - rect.left) / rect.width) * ana.main.length);
  ana.moves = ana.main.slice();
  nav(ply);
});

// ---------- opening names (Lichess's list, CC0) ----------
let openings = null, openingsLoading = false;
function openingName(start, moves) {
  if (start || !moves.length) return '';
  if (!openings) {
    if (!openingsLoading) { openingsLoading = true; fetch('/data/openings.json').then((r) => r.json()).then((o) => { openings = o; render(); }).catch(() => {}); }
    return '';
  }
  for (let i = Math.min(moves.length, 40); i >= 1; i--) {
    const o = openings[rules(null, moves.slice(0, i)).fen.split(' ').slice(0, 4).join(' ')];
    if (o) return `${o[0]} · ${o[1]}`;
  }
  return '';
}

// ---------- board rendering ----------
const squares = {};
function buildBoard() {
  els.board.innerHTML = '';
  for (let i = 0; i < 64; i++) {
    const r = 7 - Math.floor(i / 8), f = i % 8;
    const rr = flipped ? 7 - r : r, ff = flipped ? 7 - f : f;
    const name = FILES[ff] + (rr + 1);
    const el = document.createElement('div');
    el.className = 'sq' + ((rr + ff) % 2 === 0 ? ' dk' : '');
    el.dataset.sq = name;
    el.setAttribute('role', 'gridcell');
    el.setAttribute('aria-label', name);
    if (settings.coords) {
      if (r === 0) el.insertAdjacentHTML('beforeend', `<span class="co f">${FILES[ff]}</span>`);
      if (f === 0) el.insertAdjacentHTML('beforeend', `<span class="co r">${rr + 1}</span>`);
    }
    squares[name] = el;
    els.board.appendChild(el);
  }
}
const setFlip = (f) => { if (f !== flipped) { flipped = f; els.evalbar.classList.toggle('flipped', flipped); buildBoard(); } };

const pieceSrc = (pc) => `/pieces/${settings.set}/${pc}.svg`;
let selected = null, shownKey = null;
// premove: one move queued while Tesseract thinks, played the moment it replies (like Lichess)
let premove = null; // { from, to }
const premoving = () => mode === 'play' && look === null && !game.result && (online() ? netLive() && turnAt(game.start, game.moves) !== game.user : vsEngine() && thinking);
// squares a piece could reach once the engine has moved: piece geometry only, ignoring other pieces
function premoveDests(sq, pc) {
  const f = FILES.indexOf(sq[0]), r = +sq[1], out = [];
  const add = (df, dr) => { const nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 1 && nr <= 8) out.push(FILES[nf] + nr); };
  const ray = (df, dr) => { for (let i = 1; i < 8; i++) add(df * i, dr * i); };
  const t = pc[1], up = pc[0] === 'w' ? 1 : -1;
  if (t === 'P') { add(0, up); add(-1, up); add(1, up); if (r === (up === 1 ? 2 : 7)) add(0, 2 * up); }
  else if (t === 'N') [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]].forEach(([a, b]) => add(a, b));
  else if (t === 'K') { for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) if (a || b) add(a, b); if (sq === (pc[0] === 'w' ? 'e1' : 'e8')) { add(2, 0); add(-2, 0); } }
  else {
    if (t !== 'B') [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([a, b]) => ray(a, b));
    if (t !== 'R') [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b]) => ray(a, b));
  }
  return out;
}
function setPremove(from, to) {
  const pc = parseFen(rules(game.start, game.moves).fen).board[from];
  if (!pc || pc[0] !== game.user || !premoveDests(from, pc).includes(to)) return false;
  premove = { from, to };
  selected = null;
  render();
  return true;
}
function runPremove() {
  const p = premove; premove = null;
  if (!p || mode !== 'play' || game.result || thinking || turnAt(game.start, game.moves) !== game.user) { render(); return; }
  const legal = rules(game.start, game.moves).moves.filter((m) => m.startsWith(p.from + p.to));
  if (!legal.length) { render(); return; } // no longer legal: dropped
  play(legal.find((m) => m.endsWith('q')) || legal[0]); // a premoved promotion becomes a queen
}

// Pieces slide to their new squares (moves, premoves, castling rooks, take-backs, stepping through a
// game), captured pieces fade out, like Lichess. A piece the user drag-dropped is placed without sliding.
const ANIM_MS = 220;
let dropAt = null; // { from, to } of a drag-dropped move
function newPieceImg(pc) {
  const n = document.createElement('img');
  n.className = 'pc'; n.src = pieceSrc(pc); n.alt = ''; n.draggable = false; n.dataset.pc = pc;
  return n;
}
function drawPieces(board, animate = true) {
  const motion = animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prev = {};
  for (const [name, el] of Object.entries(squares)) { const img = el.querySelector('.pc:not(.ghost)'); if (img) prev[name] = img; }
  const gone = [], arrive = [];
  for (const name of Object.keys(squares)) {
    const img = prev[name], pc = board[name];
    if (img && img.dataset.pc !== pc) gone.push(name);
    if (pc && (!img || img.dataset.pc !== pc)) arrive.push(name);
  }
  // pair each arriving piece with the nearest square that lost the same piece
  const dist = (a, b) => Math.abs(FILES.indexOf(a[0]) - FILES.indexOf(b[0])) + Math.abs(+a[1] - +b[1]);
  const used = new Set(), moves = [];
  for (const b of arrive) {
    let best = null;
    for (const a of gone) if (!used.has(a) && prev[a].dataset.pc === board[b] && (!best || dist(a, b) < dist(best, b))) best = a;
    if (best) { used.add(best); moves.push([best, b]); }
  }
  const startRects = new Map(moves.map(([a]) => [a, prev[a].getBoundingClientRect()]));
  // pieces that left without a partner were captured (or the board was changed): fade them out
  for (const a of gone) {
    if (used.has(a)) continue;
    const img = prev[a];
    if (!motion) { img.remove(); continue; }
    img.classList.add('ghost');
    requestAnimationFrame(() => { img.style.opacity = '0'; });
    setTimeout(() => img.remove(), ANIM_MS + 40);
  }
  for (const [a, b] of moves) {
    const img = prev[a];
    squares[b].appendChild(img);
    const dropped = dropAt && dropAt.from === a && dropAt.to === b;
    if (!motion || dropped) { img.style.transition = 'none'; img.style.transform = ''; continue; }
    const r0 = startRects.get(a), r1 = squares[b].getBoundingClientRect();
    img.style.transition = 'none';
    img.style.transform = `translate(${r0.left - r1.left}px, ${r0.top - r1.top}px)`;
    img.classList.add('moving');
    img.getBoundingClientRect(); // apply the start position before animating
    img.style.transition = `transform ${ANIM_MS}ms cubic-bezier(.25, .8, .3, 1)`;
    img.style.transform = '';
    clearTimeout(img._t);
    img._t = setTimeout(() => { img.classList.remove('moving'); img.style.transition = ''; }, ANIM_MS + 40);
  }
  for (const b of arrive) if (!moves.some(([, x]) => x === b)) squares[b].appendChild(newPieceImg(board[b]));
  // a new piece set: swap the pictures in place
  for (const el of Object.values(squares)) for (const img of el.querySelectorAll('.pc:not(.ghost)')) if (!img.src.endsWith(pieceSrc(img.dataset.pc))) img.src = pieceSrc(img.dataset.pc);
}

function render() {
  if (mode === 'editor') return renderEditor();
  const v = view();
  const r = rulesMod ? rules(v.start, v.moves) : { fen: v.start || START, moves: [], check: false };
  const key = posCmd(v.start, v.moves);
  if (key !== shownKey) { shownKey = key; userShapes = []; }
  const pos = parseFen(r.fen);
  const last = v.moves[v.moves.length - 1];
  drawPieces(pos.board);
  for (const [name, el] of Object.entries(squares)) {
    el.classList.toggle('last', !!last && (last.slice(0, 2) === name || last.slice(2, 4) === name));
    el.classList.toggle('sel', selected === name);
    el.classList.toggle('pre', !!premove && mode === 'play' && look === null && (premove.from === name || premove.to === name));
    el.classList.toggle('check', r.check && pos.board[name] === pos.turn + 'K');
    el.querySelectorAll('.dot').forEach((n) => n.remove());
  }
  if (selected && premoving()) {
    const spc = pos.board[selected];
    if (spc) for (const to of premoveDests(selected, spc)) {
      const dot = document.createElement('span');
      dot.className = 'dot pre' + (pos.board[to] ? ' cap' : '');
      squares[to].appendChild(dot);
    }
  } else if (selected) {
    for (const m of r.moves) if (m.startsWith(selected)) {
      const to = m.slice(2, 4);
      if (squares[to].querySelector('.dot')) continue;
      const dot = document.createElement('span');
      dot.className = 'dot' + (pos.board[to] ? ' cap' : '');
      squares[to].appendChild(dot);
    }
  }
  els.board.classList.toggle('busy', (mode === 'play' && ((thinking && !vsEngine()) || !!game.result)) || (mode === 'puzzle' && pz.state !== 'solving'));
  $('moves').hidden = mode === 'puzzle';
  if (mode !== 'puzzle') renderMoves();
  renderStatus();
  $('opening').textContent = mode === 'puzzle' || !rulesMod ? '' : openingName(v.start, v.moves);
  requestIdeas();
  requestEval();
  renderShapes();
  renderReview();
  renderClocks();
  $('undo').disabled = thinking || !rulesMod || !canTakeBack();
  showOppFields();
  renderNet();
  if (mode === 'analysis') {
    $('nav-first').disabled = $('nav-prev').disabled = ana.ply === 0;
    $('nav-next').disabled = $('nav-last').disabled = ana.ply >= ana.moves.length;
    $('back-main').hidden = !(ana.review && ana.main.length && !sameLine(ana.moves, ana.main, Math.max(ana.moves.length, ana.main.length)));
    $('review-btn').textContent = ana.review && ana.review.key === lineKey(ana.start, ana.moves) ? (ana.review.done ? 'Reviewed' : 'Reviewing…') : 'Review game';
    $('review-btn').disabled = !ana.moves.length || (ana.review && ana.review.key === lineKey(ana.start, ana.moves));
  }
  if (mode === 'play') {
    const at = look ?? game.moves.length;
    $('game-nav').hidden = !game.moves.length;
    $('g-first').disabled = $('g-prev').disabled = at === 0;
    $('g-next').disabled = $('g-last').disabled = at >= game.moves.length;
    const over = document.querySelector('.over');
    if (over) over.hidden = look !== null; // let the board be seen while looking back
  }
  if (mode === 'puzzle') renderPuzzle();
}

function renderMoves() {
  if (!rulesMod) return;
  const start = mode === 'analysis' ? ana.start : game.start;
  const moves = mode === 'analysis' ? ana.moves : game.moves;
  const cur = mode === 'analysis' ? ana.ply - 1 : (look ?? moves.length) - 1;
  const sans = sanList(start, moves);
  const p = parseFen(fenOf(start, []));
  // review marks for moves that are still on the reviewed line
  const marks = [];
  if (mode === 'analysis' && ana.review && ana.review.key === lineKey(ana.start, ana.main)) {
    const mv = reviewMoves();
    for (let i = 0; i < mv.length && i < moves.length && moves[i] === ana.main[i]; i++) marks[i] = mv[i].cls;
  }
  const cells = (p.turn === 'b' ? [null] : []).concat(sans);
  els.movelist.innerHTML = '';
  els.movelist.style.counterReset = 'mv ' + (p.full - 1);
  for (let i = 0; i < cells.length; i += 2) {
    const li = document.createElement('li');
    for (let j = i; j < i + 2; j++) {
      const span = document.createElement('span');
      const ply = j - (p.turn === 'b' ? 1 : 0);
      if (cells[j] === null) span.textContent = '…';
      else if (cells[j] !== undefined) {
        span.textContent = cells[j];
        if (marks[ply]) { span.classList.add('c-' + marks[ply]); span.textContent += CLS[marks[ply]].glyph; }
        if (mode === 'analysis' && ana.main.length && ply < moves.length && ply >= 0 && (ply >= ana.main.length || !sameLine(moves, ana.main, ply + 1)) && ana.review) span.classList.add('side-line');
        if (ply === cur) span.classList.add('cur');
        span.classList.add('click'); span.onclick = () => (mode === 'analysis' ? nav(ply + 1) : lookAt(ply + 1));
      }
      li.appendChild(span);
    }
    els.movelist.appendChild(li);
  }
  els.movesEmpty.hidden = sans.length > 0;
  const curEl = els.movelist.querySelector('.cur');
  if ((mode === 'play' && look === null) || !curEl) els.moves.scrollTop = els.moves.scrollHeight;
  else { // scroll the list only: scrollIntoView would move the whole page and push the board off the screen
    const c = curEl.getBoundingClientRect(), l = els.moves.getBoundingClientRect();
    if (c.top < l.top) els.moves.scrollTop -= l.top - c.top + 8;
    else if (c.bottom > l.bottom) els.moves.scrollTop += c.bottom - l.bottom + 8;
  }
  if (mode === 'play') game._sans = sans;
}

function setStatus(text, kind) {
  els.statusText.textContent = text;
  els.status.className = 'status' + (kind ? ' ' + kind : '');
}
const colorName = (c) => (c === 'w' ? 'White' : 'Black');
function resultText(res) {
  if (res.winner === null) return `Draw by ${res.why}.`;
  if (!vsEngine()) return `${colorName(res.winner)} wins by ${res.why}.`;
  return res.winner === game.user ? `You win by ${res.why}.` : `${oppName()} wins by ${res.why}.`;
}
function renderStatus() {
  if (!rulesMod) return setStatus('Loading engine…', '');
  if (mode === 'puzzle') return setStatus('', '');
  if (mode === 'analysis') {
    const v = view();
    const o = outcome(v.start, v.moves);
    if (o) return setStatus(o.winner === null ? `Draw by ${o.why}.` : `${colorName(o.winner)} wins by ${o.why}.`, '');
    return setStatus(`${colorName(turnAt(v.start, v.moves))} to move`, 'you');
  }
  if (look !== null) {
    setStatus(look ? `Looking at ${moveNo(game.start, look - 1)} ${sanAt(game.start, game.moves, look - 1)}. ` : 'Looking at the start. ', '');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'link'; b.textContent = 'Back to the game'; b.onclick = () => lookAt(null);
    els.statusText.appendChild(b);
    return;
  }
  if (game.result) return setStatus(resultText(game.result), '');
  if (online()) return setStatus(...netStatus());
  if (!vsEngine()) return setStatus(`${colorName(turnAt(game.start, game.moves))} to move`, 'you');
  if (vsClone()) {
    if (clone.state === 'error' && !thinking && turnAt(game.start, game.moves) !== game.user) {
      setStatus('Mihir could not be downloaded. ', '');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'link'; b.textContent = 'Try again'; b.onclick = maybeEngineMove;
      els.statusText.appendChild(b);
      return;
    }
    if (thinking) return setStatus(clone.state === 'ready' ? 'Mihir is thinking' : cloneLoadText(), 'thinking');
    return setStatus(turnAt(game.start, game.moves) === game.user ? 'Your move' : 'Waiting', 'you');
  }
  if (thinking) return setStatus(lastInfo ? `Tesseract is thinking · depth ${lastInfo.depth}` : 'Tesseract is thinking', 'thinking');
  if (!engineReady) return setStatus('Loading engine…', '');
  setStatus(turnAt(game.start, game.moves) === game.user ? 'Your move' : 'Waiting', 'you');
}

function showOver() {
  document.querySelector('.over')?.remove();
  if (!game.result || mode !== 'play') return;
  document.querySelector('.promo')?.remove(); // e.g. time ran out while choosing a piece
  const { winner, why } = game.result;
  const head = winner === null ? 'Draw.' : !vsEngine() ? `${colorName(winner)} wins.` : winner === game.user ? 'You win.' : `${oppName()} wins.`;
  const box = document.createElement('div');
  box.className = 'over';
  box.innerHTML = `<div><strong>${head}</strong><span>By ${why}${vsTess() ? `, level ${game.level}` : ''}.</span></div><div class="over-actions"><button type="button" class="pill pill-accent over-review" data-a="review"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l5-6 4 4 4-7 5 9"/></svg>Review game</button><button type="button" class="pill pill-outline" data-a="again">Play again</button></div>`;
  box.querySelector('[data-a="review"]').onclick = () => { analyzeGame(); startReview(); };
  const again = box.querySelector('[data-a="again"]');
  if (online()) again.textContent = 'Rematch';
  again.onclick = online() ? askRematch : newGame;
  els.board.parentElement.appendChild(box);
  recordGame();
}

// ---------- evaluation bar ----------
function updateEval(info, color) {
  if (!info) return;
  let white;
  if (info.mate === 0) white = -2000; // side to move is checkmated
  else if (info.mate !== null) white = (info.mate > 0 ? 1 : -1) * 2000;
  else white = info.cp ?? 0;
  if (color === 'b') white = -white;
  const frac = 1 / (1 + Math.exp(-white / 250));
  els.evalbar.querySelector('i').style.height = (frac * 100).toFixed(1) + '%';
  els.evalbar.title = info.mate === 0 ? 'Checkmate' : info.mate !== null ? `Mate in ${Math.abs(info.mate)}` : `${white > 0 ? '+' : ''}${(white / 100).toFixed(2)} (White's view)`;
  const num = $('eval-num');
  num.textContent = info.mate === 0 ? '#' : info.mate !== null ? `M${Math.abs(info.mate)}` : Math.abs(white / 100).toFixed(1);
  num.className = white >= 0 ? 'w' : 'b';
}
// The bar always shows a full-strength evaluation of the position on the board. It uses Tesseract's
// ideas when those already run at full strength on that position, otherwise its own worker.
const evalw = { worker: null, ready: false, busy: false, key: null, want: null, fen: null, cache: new Map() }; // cache: finished results by position
const evalFromIdeas = () => evalShown() && ideasVisible() && !mihirIdeas() && ideasLevel() === 10;
const evalWantIdeas = () => { const v = view(); return posCmd(v.start, v.moves) + '|' + settings.lines + '|10|' + mode; };
function startEvalWorker() {
  if (evalw.worker) evalw.worker.terminate();
  evalw.ready = false; evalw.busy = false; evalw.key = null;
  evalw.worker = new Worker(engineUrl(0));
  evalw.worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { evalw.ready = true; runEval(); }
    else if (m.type === 'line') onEvalLine(m.line);
  };
}
function requestEval() {
  if (!rulesMod || !evalShown()) { evalw.want = null; if (evalw.busy) startEvalWorker(); return; }
  const v = view();
  const want = posCmd(v.start, v.moves);
  if (evalFromIdeas()) {
    // the ideas worker answers; show its current line if it is for this position
    evalw.want = null;
    if (evalw.shown !== want) { evalw.shown = want; resetEval(); }
    if (ideas.lines[0] && ideas.want === evalWantIdeas()) updateEval(ideas.lines[0], ideas.fen.split(' ')[1]);
    return;
  }
  if (want === evalw.want) { const c = evalw.cache.get(want) || (evalw.key === want && evalw.info); if (c) updateEval(c, evalw.fen.split(' ')[1]); return; }
  evalw.want = want; evalw.shown = want; evalw.fen = fenOf(v.start, v.moves);
  if (evalw.cache.has(want)) { // already worked out: show it at once, no new search
    evalw.info = evalw.cache.get(want);
    if (!evalw.busy) evalw.key = want;
    updateEval(evalw.info, evalw.fen.split(' ')[1]);
    if (evalw.busy) startEvalWorker();
    return;
  }
  const r = rules(v.start, v.moves);
  if (!r.moves.length) { // game over on the board
    if (r.check) updateEval({ mate: 0, cp: null }, evalw.fen.split(' ')[1]);
    else resetEval();
    evalw.want = null;
    return;
  }
  resetEval();
  if (!evalw.worker) return startEvalWorker();
  if (evalw.busy) startEvalWorker(); // a search can't be interrupted: restart the worker
  else { evalw.key = null; runEval(); }
}
function runEval() {
  if (!evalw.ready || !evalw.want || evalw.busy || evalw.key === evalw.want || evalw.cache.has(evalw.want)) return;
  evalw.key = evalw.want;
  evalw.info = null;
  evalw.busy = true;
  const w = evalw.worker;
  w.postMessage('setoption name MultiPV value 1');
  w.postMessage('setoption name WebLevel value 10');
  w.postMessage('position ' + evalw.want);
  w.postMessage(`go movetime ${mode === 'analysis' ? 4000 : 1500}`);
}
function onEvalLine(line) {
  if (line.startsWith('info depth') && line.includes(' score ')) {
    if (evalw.key !== evalw.want) return;
    evalw.info = parseScore(line);
    if (evalShown() && !evalFromIdeas()) updateEval(evalw.info, evalw.fen.split(' ')[1]);
  } else if (line.startsWith('bestmove')) {
    evalw.busy = false;
    if (evalw.key === evalw.want && evalw.info) {
      if (evalw.cache.size > 300) evalw.cache.clear();
      evalw.cache.set(evalw.key, evalw.info);
    }
    if (evalw.want && evalw.want !== evalw.key) runEval();
  }
}
const resetEval = () => {
  els.evalbar.title = 'Evaluation (working it out…)'; els.evalbar.querySelector('i').style.height = '50%'; $('eval-num').textContent = '0.0'; $('eval-num').className = 'w'; };
const evalShown = () => mode === 'analysis' || (settings.showEval && mode === 'play' && !netLive()); // Analysis always shows it

// ---------- clocks ----------
const clockLeft = (c) => {
  if (!game.clock) return 0;
  const running = !game.result && game.moves.length > 0 && turnAt(game.start, game.moves) === c;
  return game.clock[c] - (running ? Date.now() - game.turnStart : 0);
};
const fmtClock = (ms) => {
  ms = Math.max(0, ms);
  if (ms < 10000) return (ms / 1000).toFixed(1);
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
function renderClocks() {
  // clocks sit above and below the board: the player at the bottom of the board gets the bottom clock
  const show = !!(mode === 'play' && game.tc && game.clock);
  const els2 = [$('clock-top'), $('clock-bottom')];
  els2.forEach((el) => { el.hidden = !show; });
  document.querySelector('.board-col').classList.toggle('timed', show);
  if (!show || !rulesMod) return;
  const turn = turnAt(game.start, game.moves);
  const order = flipped ? ['w', 'b'] : ['b', 'w'];
  order.forEach((c, i) => {
    const el = els2[i];
    el.dataset.c = c;
    el.querySelector('span').textContent = vsEngine() ? (c === game.user ? 'You' : online() ? 'Friend' : oppName()) : colorName(c);
    const left = clockLeft(c);
    el.querySelector('b').textContent = fmtClock(left);
    el.classList.toggle('on', !game.result && turn === c && game.moves.length > 0);
    el.classList.toggle('low', left < 20000);
  });
}
function tickClocks() {
  if (!game.tc || !game.clock || game.result || !rulesMod) return;
  if (online()) { if (mode === 'play') renderClocks(); return; } // the server decides when time is up
  // his clock waits while he is still downloading
  if (vsClone() && clone.state !== 'ready' && turnAt(game.start, game.moves) !== game.user) game.turnStart = Date.now();
  const turn = turnAt(game.start, game.moves);
  if (game.moves.length > 0 && clockLeft(turn) <= 0) {
    game.clock[turn] = 0;
    const other = turn === 'w' ? 'b' : 'w';
    // official rule: running out of time is a draw if the opponent has only a king (it could never checkmate)
    const board = parseFen(rules(game.start, game.moves).fen).board;
    const loneKing = !Object.values(board).some((pc) => pc[0] === other && pc[1] !== 'K');
    game.result = loneKing ? { winner: null, why: 'timeout (the other side has only a king)' } : { winner: other, why: 'timeout' };
    premove = null;
    thinkToken++;
    stopPonder();
    if (thinking && vsTess()) dropSearch();
    thinking = false;
    sound('end');
    persist(); render(); showOver();
    return;
  }
  if (mode === 'play') renderClocks();
}
setInterval(tickClocks, 100);

// ---------- shapes: arrows and circles drawn with the right mouse button, plus Tesseract's arrows ----------
const COLORS = { g: '#15781b', r: '#b52828', b: '#1f5fd1', y: '#e69500' };
const MIHIR_COLOR = '#12b5a6';
let userShapes = [], drawing = null;
function sqXY(sq) {
  const f = FILES.indexOf(sq[0]), r = +sq[1] - 1;
  return [(flipped ? 7 - f : f) + 0.5, (flipped ? r : 7 - r) + 0.5];
}
function arrowEl(from, to, color, width, opacity) {
  const [x1, y1] = sqXY(from), [x2, y2] = sqXY(to);
  const L = Math.hypot(x2 - x1, y2 - y1), dx = (x2 - x1) / L, dy = (y2 - y1) / L, nx = -dy, ny = dx;
  const head = Math.min(0.42, L * 0.5), hw = width * 1.9, w = width / 2;
  const bx = x1 + dx * (L - head - 0.06), by = y1 + dy * (L - head - 0.06);
  const tx = x1 + dx * (L - 0.06), ty = y1 + dy * (L - 0.06);
  const sx = x1 + dx * 0.18, sy = y1 + dy * 0.18;
  const pts = [[sx + nx * w, sy + ny * w], [bx + nx * w, by + ny * w], [bx + nx * hw, by + ny * hw], [tx, ty], [bx - nx * hw, by - ny * hw], [bx - nx * w, by - ny * w], [sx - nx * w, sy - ny * w]];
  return `<polygon points="${pts.map((p) => p.map((n) => n.toFixed(3)).join(',')).join(' ')}" fill="${color}" opacity="${opacity}"/>`;
}
function circleEl(sq, color) {
  const [x, y] = sqXY(sq);
  return `<circle cx="${x}" cy="${y}" r="0.45" fill="none" stroke="${color}" stroke-width="0.075" opacity="0.85"/>`;
}
function renderShapes() {
  const svg = $('shapes');
  if (mode === 'editor') { svg.innerHTML = ''; return; }
  let out = '';
  if (ideasVisible() && ideas.lines.length) {
    const v = view();
    if (ideas.start === v.start && ideas.moves.join() === v.moves.join()) {
      const seen = new Set();
      const him = mihirIdeas();
      ideas.lines.filter(Boolean).slice(0, him ? settings.lines : undefined).forEach((l, i) => {
        const m = l.pv[0];
        if (!m || seen.has(m)) return;
        seen.add(m);
        const a = him
          ? arrowEl(m.slice(0, 2), m.slice(2, 4), MIHIR_COLOR, 0.09 + 0.13 * l.p, 0.2 + 0.65 * Math.sqrt(l.p)) // thicker = more likely
          : arrowEl(m.slice(0, 2), m.slice(2, 4), '#0070ff', i === 0 ? 0.2 : 0.13, i === 0 ? 0.85 : 0.45);
        out = i === 0 ? out + a : a + out; // best arrow drawn last (on top)
      });
    }
  }
  if (mode === 'puzzle' && pz.hint && pz.state === 'solving') {
    const m = pz.cur.moves[pz.moves.length];
    if (m) out += circleEl(m.slice(0, 2), '#0070ff');
  }
  const all = drawing && drawing.to ? userShapes.concat([drawing]) : userShapes;
  for (const s of all) out += s.from === s.to ? circleEl(s.from, COLORS[s.color]) : arrowEl(s.from, s.to, COLORS[s.color], 0.16, 0.85);
  svg.innerHTML = out;
}
function toggleShape(s) {
  const i = userShapes.findIndex((x) => x.from === s.from && x.to === s.to);
  if (i >= 0) { const same = userShapes[i].color === s.color; userShapes.splice(i, 1); if (same) return; }
  userShapes.push(s);
}
const shapeColor = (e) => (e.shiftKey && (e.altKey || e.metaKey) ? 'y' : e.shiftKey ? 'r' : e.altKey || e.metaKey ? 'b' : 'g');

// ---------- making moves ----------
function play(uci) {
  const before = rules(game.start, game.moves);
  if (!before.moves.includes(uci) || game.result) return false;
  const capture = !!parseFen(before.fen).board[uci.slice(2, 4)];
  const mover = before.fen.split(' ')[1];
  if (game.tc && game.clock) {
    (game.clockHist ||= []).push({ ...game.clock });
    if (game.moves.length > 0) game.clock[mover] -= Date.now() - game.turnStart;
    game.clock[mover] += game.tc.inc;
    game.turnStart = Date.now();
  }
  game.moves.push(uci);
  if (online() && mover === game.user) sendMove(uci);
  look = null; // a new move brings you back to the live position
  // Tesseract moved while you had a piece picked up (to premove): keep it picked up, unless it was captured,
  // so your next click finishes the move instead of being lost
  const keep = selected && vsEngine() && mover !== game.user && selected !== uci.slice(2, 4)
    && parseFen(rules(game.start, game.moves).fen).board[selected]?.[0] === game.user;
  if (!keep) selected = null;
  game.result = outcome(game.start, game.moves);
  if (game.result) selected = null;
  if (mode === 'play') sound(capture ? 'capture' : 'move');
  persist();
  render();
  if (game.result) { showOver(); if (mode === 'play') sound('end'); }
  else maybeEngineMove();
  return true;
}

function anaPlay(uci) {
  const v = view();
  const before = rules(v.start, v.moves);
  if (!before.moves.includes(uci)) return false;
  const capture = !!parseFen(before.fen).board[uci.slice(2, 4)];
  if (ana.moves[ana.ply] !== uci) {
    ana.moves = ana.moves.slice(0, ana.ply).concat([uci]);
    // without a review there is no separate game line: the board's line is the game
    if (!ana.review) { ana.main = []; ana.you = null; }
  }
  ana.ply++;
  selected = null;
  sound(capture ? 'capture' : 'move');
  persist();
  render();
  return true;
}

function canMove(pc) {
  if (!pc || !rulesMod) return false;
  const v = view();
  if (mode === 'analysis') return pc[0] === turnAt(v.start, v.moves);
  if (mode === 'puzzle') return pz.state === 'solving' && !pz.busy && pc[0] === pz.color && turnAt(v.start, v.moves) === pz.color;
  if (game.result || look !== null) return false;
  if (online()) return netLive() && pc[0] === game.user;
  if (thinking) return vsEngine() && pc[0] === game.user;
  const turn = turnAt(game.start, game.moves);
  if (!vsEngine()) return pc[0] === turn;
  return pc[0] === game.user && turn === game.user;
}

function tryUserMove(from, to) {
  if (premoving()) return setPremove(from, to);
  const v = view();
  const legal = rules(v.start, v.moves).moves.filter((m) => m.startsWith(from + to));
  if (!legal.length) return false;
  if (mode === 'play' && (thinking || game.result)) return false;
  const color = turnAt(v.start, v.moves);
  const go = (m) => (mode === 'analysis' ? anaPlay(m) : mode === 'puzzle' ? pzMove(m) : play(m));
  if (legal.length > 1 || legal[0].length === 5) { askPromotion(from, to, color, go); return true; }
  return go(legal[0]);
}

function askPromotion(from, to, color, go) {
  const box = document.createElement('div');
  box.className = 'promo';
  const row = document.createElement('div');
  for (const p of ['q', 'r', 'b', 'n']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[p]);
    b.innerHTML = `<img src="${pieceSrc(color + p.toUpperCase())}" alt="">`;
    b.onclick = () => { box.remove(); go(from + to + p); };
    row.appendChild(b);
  }
  box.appendChild(row);
  box.onclick = (e) => { if (e.target === box) { box.remove(); selected = null; render(); } };
  els.board.parentElement.appendChild(box);
}

// ---------- puzzles ----------
function loadPuzzles() {
  if (pz.list || pz.loading) return;
  pz.loading = true;
  fetch('/data/puzzles.json').then((r) => r.json()).then((list) => {
    pz.list = list.map(([fen, moves, rating], id) => ({ id, fen, moves: moves.split(' '), rating }));
    pz.loading = false;
    if (mode === 'puzzle' && !pz.cur) nextPuzzle(pz.wantId);
  }).catch(() => { pz.loading = false; $('pz-msg').textContent = 'The puzzles could not be loaded. Check your connection and open Puzzles again.'; });
}
function nextPuzzle(id = null) {
  if (pz.practice) return nextMistake();
  if (!pz.list || !rulesMod) return loadPuzzles();
  if (!pz.list.length) { $('pz-msg').textContent = 'No puzzles available.'; return; }
  let p = id !== null && pz.list[id] ? pz.list[id] : null;
  if (!p) {
    const near = (w) => pz.list.filter((q) => !pzSeen.has(q.id) && Math.abs(q.rating - settings.pr) <= w);
    let pool = near(150);
    if (pool.length < 5) pool = near(350);
    if (!pool.length) pool = pz.list.filter((q) => !pzSeen.has(q.id));
    if (!pool.length) { pzSeen.clear(); pool = pz.list; }
    p = pool[Math.floor(Math.random() * pool.length)];
  }
  pz.cur = p; pz.moves = []; pz.failed = pz.missed = false; pz.hint = false; pz.rated = false; pz.msg = '';
  startPuzzle(p);
}
function startPuzzle(p) {
  pz.color = p.color || (parseFen(p.fen).turn === 'w' ? 'b' : 'w'); // the solver answers the mistake
  pz.state = p.intro === false ? 'solving' : 'intro';
  setFlip(pz.color === 'b');
  selected = null;
  render();
  if (p.intro === false) return; // your first move of the game: nothing to play before it
  pz.busy = true;
  setTimeout(() => {
    if (pz.cur !== p) return;
    pz.busy = false;
    pz.moves.push(p.moves[0]);
    pz.state = 'solving';
    sound('move');
    render();
  }, 700);
}
function ratePuzzle(win) {
  if (pz.rated || pz.practice) return; // your own mistakes don't change the rating
  pz.rated = true;
  const exp = 1 / (1 + Math.pow(10, (pz.cur.rating - settings.pr) / 400));
  const k = settings.prn < 20 ? 40 : 20;
  const delta = Math.round(k * ((win ? 1 : 0) - exp));
  settings.pr = Math.max(400, settings.pr + delta);
  settings.prn++;
  pz.delta = delta;
  pzSeen.add(pz.cur.id);
  if (resetting) return;
  try { localStorage.setItem(PZ_KEY, JSON.stringify([...pzSeen].slice(-3000))); } catch { /* ignore */ }
  persist();
}
function pzMove(uci) {
  const p = pz.cur;
  const want = p.moves[pz.moves.length];
  const before = rules(p.fen, pz.moves);
  const after = rules(p.fen, pz.moves.concat(uci));
  const mates = after.check && !after.moves.length;
  selected = null;
  if (p.mistake && uci !== want && !mates) return checkMistakeMove(uci, before, after);
  if (uci !== want && !mates) {
    pz.failed = pz.missed = true;
    ratePuzzle(false);
    pz.msg = 'Not the move. Try again, or look at the solution.';
    sound('capture');
    render();
    return false;
  }
  pz.moves.push(uci);
  sound(parseFen(before.fen).board[uci.slice(2, 4)] ? 'capture' : 'move');
  if (mates || pz.moves.length >= p.moves.length) {
    pz.state = 'done';
    ratePuzzle(!pz.failed);
    if (p.mistake) mistakeSolved(p);
    pz.msg = p.mistake ? mistakeMsg(p) : pz.missed ? 'Solved, after a miss.' : pz.hint ? 'Solved, with a hint.' : 'Solved!';
    render();
    return true;
  }
  pz.msg = 'Correct. Keep going.';
  pz.busy = true;
  render();
  setTimeout(() => {
    if (pz.cur !== p) return;
    const r = p.moves[pz.moves.length];
    pz.moves.push(r);
    pz.busy = false;
    sound('move');
    render();
  }, 450);
  return true;
}
function showSolution() {
  const p = pz.cur;
  if (!p || pz.state !== 'solving' || pz.busy) return;
  ratePuzzle(false);
  if (p.mistake) pz.missed = true;
  pz.state = 'shown';
  pz.msg = 'Showing the solution…';
  const step = () => {
    if (pz.cur !== p || pz.moves.length >= p.moves.length) { pz.msg = p.mistake ? `The best move was ${pzSan(p, p.moves[p.moves.length - 1])}. You played ${pzSan(p, p.played)}.` : 'That was the solution.'; render(); return; }
    const m = p.moves[pz.moves.length];
    pz.moves.push(m);
    sound('move');
    render();
    setTimeout(step, 650);
  };
  step();
}
function renderPuzzle() {
  renderPractice();
  if (pz.practice && !pz.cur) return;
  if (!pz.practice) $('pz-rating').innerHTML = `${settings.pr}${pz.rated && pz.delta ? ` <small class="${pz.delta > 0 ? 'up' : 'down'}">${pz.delta > 0 ? '+' : ''}${pz.delta}</small>` : ''}`;
  if (!pz.cur) { $('pz-msg').textContent = pz.list ? '' : 'Loading puzzles…'; $('pz-meta').textContent = ''; return; }
  $('pz-meta').textContent = pz.rated || pz.state !== 'solving' && pz.state !== 'intro' ? `Puzzle #${pz.cur.id + 1} · rated ${pz.cur.rating}` : `Puzzle #${pz.cur.id + 1}`;
  const p0 = pz.cur;
  if (p0.mistake) $('pz-meta').textContent = p0.src;
  let msg;
  if (p0.mistake && pz.state === 'intro') msg = 'Back in your game…';
  else if (p0.mistake && pz.state === 'solving' && !pz.msg) msg = `You played ${pzSan(p0, p0.played)} here. Find something better.`;
  else if (pz.state === 'intro') msg = `${colorName(pz.color === 'w' ? 'b' : 'w')} is about to make a mistake…`;
  else if (pz.state === 'solving') msg = pz.msg && (pz.moves.length > 1 || pz.failed || p0.mistake) ? pz.msg : `Find the best move for ${colorName(pz.color)}.`;
  else msg = pz.msg;
  const el = $('pz-msg');
  el.textContent = msg || '';
  el.className = 'pz-msg' + (pz.state === 'done' ? (pz.failed ? '' : ' good') : pz.failed && pz.msg && pz.state === 'solving' ? ' bad' : '');
  $('pz-hint').disabled = $('pz-show').disabled = pz.state !== 'solving';
  $('pz-next').classList.toggle('ready', pz.state === 'done' || pz.state === 'shown');
}
$('pz-next').onclick = () => { if (pz.cur && pz.state === 'solving' && !pz.rated && pz.moves.length > 1) ratePuzzle(false); pz.msg = ''; nextPuzzle(); };
// ---------- your mistakes: positions from your reviewed games where you went wrong, saved to practise ----------
const loadMistakes = () => { try { return JSON.parse(localStorage.getItem(MIS_KEY)) || []; } catch { return []; } };
const saveMistakes = (list) => { if (resetting) return; try { localStorage.setItem(MIS_KEY, JSON.stringify(list.slice(0, 300))); } catch { /* full */ } };
// the mistakes and blunders of one side in the reviewed game, as puzzles
function mistakesOf(color) {
  if (!ana.review || !ana.review.done) return [];
  const out = [];
  reviewMoves().forEach((m, i) => {
    if (m.color !== color || (m.cls !== 'mistake' && m.cls !== 'blunder') || !m.best) return;
    const intro = i > 0;
    const fen = fenOf(ana.start, ana.main.slice(0, intro ? i - 1 : 0));
    out.push({
      mistake: true, key: fen + '|' + ana.main.slice(intro ? i - 1 : 0, i + 1).join(' '), fen, color, intro,
      moves: (intro ? [ana.main[i - 1]] : []).concat(m.best), played: ana.main[i], ev: ana.review.evals[i],
      src: ['Move ' + moveNo(ana.start, i).replace(/\D/g, ''), ana.src].filter(Boolean).join(' · '), done: false,
    });
  });
  return out;
}
// newest first; a mistake you already solved stays solved if its game is reviewed again
function addMistakes(items) {
  const old = loadMistakes();
  const known = new Set(old.map((x) => x.key));
  const fresh = items.filter((x) => !known.has(x.key));
  if (fresh.length) saveMistakes(fresh.concat(old));
}
function practise(items = null) {
  if (items) addMistakes(items);
  pz.practice = true;
  pz.queue = items ? items.slice() : null; // null = everything saved
  pz.cur = null;
  setMode('puzzle');
  showBoard();
}
function mistakeQueue() { return pz.queue || loadMistakes().filter((x) => !x.done); }
function nextMistake() {
  if (!rulesMod) return;
  const q = mistakeQueue();
  const at = pz.cur ? q.findIndex((x) => x.key === pz.cur.key) : -1;
  // a game's own list is walked once; the saved list goes round until everything is solved
  const p = pz.queue ? q[at + 1] : q.length ? q[(Math.max(at, pz.cur ? (pz.at ?? 0) - 1 : -1) + 1) % q.length] : null;
  pz.moves = []; pz.failed = pz.missed = pz.hint = pz.rated = pz.busy = false; pz.msg = ''; pz.delta = 0;
  if (!p) {
    pz.finished = !!pz.queue;
    pz.cur = null; pz.queue = null; pz.state = 'idle'; selected = null;
    render();
    return;
  }
  pz.finished = false;
  pz.at = q.indexOf(p);
  pz.cur = p;
  startPuzzle(p);
}
const pzBase = (p) => (p.intro === false ? [] : [p.moves[0]]);
const pzSan = (p, uci) => { const b = pzBase(p); return toSan(rules(p.fen, b), uci, rules(p.fen, b.concat(uci))); };
function mistakeSolved(p) {
  if (pz.missed || pz.hint) return; // it comes back until you find it on your own
  saveMistakes(loadMistakes().map((x) => (x.key === p.key ? { ...x, done: true } : x)));
}
const mistakeMsg = (p) => (pz.missed ? 'That is the move. This one will come back.' : pz.hint ? 'That is it, with a hint. This one will come back.' : `Solved! In the game you played ${pzSan(p, p.played)}.`);
// one-off full-strength evaluation (White's view) of a position, in its own worker
function evaluate(start, moves, ms) {
  return new Promise((resolve) => {
    const w = new Worker(engineUrl(0));
    let last = null;
    const end = (v) => { w.terminate(); resolve(v); };
    w.onerror = () => end(null);
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') ['setoption name MultiPV value 1', 'setoption name WebLevel value 10', 'position ' + posCmd(start, moves), `go movetime ${ms}`].forEach((c) => w.postMessage(c));
      else if (m.type === 'line' && m.line.startsWith('info depth')) last = parseScore(m.line) || last;
      else if (m.type === 'line' && m.line.startsWith('bestmove')) end(whiteScore(last, turnAt(start, moves)));
    };
  });
}
// a move other than the engine's favourite also counts when it keeps the position about as good
async function checkMistakeMove(uci, before, after) {
  const p = pz.cur, base = pz.moves.slice();
  const wrong = (msg) => { pz.failed = pz.missed = true; pz.msg = msg; sound('capture'); render(); return false; };
  if (uci === p.played) return wrong('That is what you played in the game. Look for something else.');
  pz.moves = base.concat(uci);
  pz.busy = true; pz.msg = 'Checking your move…';
  sound(parseFen(before.fen).board[uci.slice(2, 4)] ? 'capture' : 'move');
  render();
  const v = after.moves.length ? await evaluate(p.fen, pz.moves, REVIEW_MS) : 0; // no moves left and not mate: stalemate
  if (pz.cur !== p || pz.state !== 'solving' || !pz.busy) return false;
  pz.busy = false;
  const sgn = p.color === 'w' ? 1 : -1;
  if (v !== null && winPct(sgn * p.ev) - winPct(sgn * v) < 5) {
    pz.state = 'done';
    mistakeSolved(p);
    pz.msg = `Good move! ${pzSan(p, p.moves[p.moves.length - 1])} was the engine's choice, but yours works too.`;
    render();
    return true;
  }
  pz.moves = base;
  return wrong(`${pzSan(p, uci)} is not good enough. Try again, or look at the solution.`);
}
function renderPractice() {
  const left = loadMistakes().filter((x) => !x.done).length;
  document.querySelectorAll('#pz-kind button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.k === 'mine') === !!pz.practice)));
  $('mis-count').textContent = left ? `(${left})` : '';
  $('pz-label').textContent = pz.practice ? 'Mistakes left to fix' : 'Your puzzle rating';
  $('pz-note').textContent = pz.practice
    ? 'When you review a game against Tesseract or Mihir, your mistakes and blunders are saved here. Solve one without help and it is gone for good.'
    : "Puzzles come from Tesseract's own games: one side just made a mistake, and there is one clearly best way to punish it.";
  $('pz-share').hidden = !!pz.practice;
  $('pz-analyze').hidden = !pz.cur;
  if (!pz.practice) return;
  $('pz-rating').textContent = left;
  if (pz.cur) return;
  $('pz-meta').textContent = '';
  $('pz-msg').className = 'pz-msg' + (pz.finished ? ' good' : '');
  $('pz-msg').textContent = pz.finished ? (left ? 'That was the last one from this game. Press Next to go over everything you have saved.' : 'All done. Nice work!')
    : left ? 'Press Next to start.' : 'Nothing to fix yet. Play a game, then press Review.';
  $('pz-hint').disabled = $('pz-show').disabled = true;
  $('pz-next').classList.toggle('ready', left > 0);
}
document.querySelectorAll('#pz-kind button').forEach((b) => (b.onclick = () => {
  const mine = b.dataset.k === 'mine';
  if (mine === !!pz.practice) return;
  pz.practice = mine; pz.queue = null; pz.cur = null; pz.finished = false; pz.moves = []; pz.msg = ''; pz.state = 'idle'; pz.rated = false; pz.busy = false;
  selected = null;
  render();
  nextPuzzle();
}));
$('pz-hint').onclick = () => { pz.hint = true; if (!pz.failed) { pz.failed = true; } renderShapes(); };
$('pz-show').onclick = showSolution;
$('pz-analyze').onclick = () => { if (!pz.cur) return; ana.start = pz.cur.fen; ana.you = null; ana.moves = pz.moves.slice(); ana.main = []; ana.review = null; ana.ply = ana.moves.length; setMode('analysis'); };
$('pz-share').onclick = () => { if (pz.cur) copyText($('pz-share'), `${location.origin}/#puzzle=${pz.cur.id + 1}`, 'Copy link to this puzzle'); };

// ---------- pointer input: click-click, drag, right-button drawing, and the editor ----------
let drag = null;
const sqAt = (x, y) => document.elementsFromPoint(x, y).find((n) => n.classList?.contains('sq'))?.dataset.sq || null;
els.board.addEventListener('contextmenu', (e) => e.preventDefault());
els.board.addEventListener('pointerdown', (e) => {
  const sqEl = e.target.closest('.sq');
  if (!sqEl || !rulesMod) return;
  const name = sqEl.dataset.sq;
  if (mode === 'editor') return editorDown(e, name);
  if (e.button === 2) {
    e.preventDefault();
    drawing = { from: name, to: null, color: shapeColor(e) };
    els.board.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  if (mode === 'play' && look !== null) { lookAt(null); return; } // looking back: a click returns to the game
  if (userShapes.length) { userShapes = []; renderShapes(); }
  if (premove) { premove = null; selected = null; render(); }
  const v = view();
  const pc = parseFen(rules(v.start, v.moves).fen).board[name];
  const mine = canMove(pc);
  if (premoving() && selected && selected !== name) {
    const spc = parseFen(rules(v.start, v.moves).fen).board[selected];
    if (spc && premoveDests(selected, spc).includes(name)) { setPremove(selected, name); return; }
  }
  if (selected && selected !== name && !mine) {
    if (!tryUserMove(selected, name)) { selected = null; render(); }
    return;
  }
  if (!mine) { selected = null; render(); return; }
  e.preventDefault();
  const wasSelected = selected === name;
  selected = name;
  render();
  const img = squares[name].querySelector('.pc:not(.ghost)');
  if (!img) return;
  drag = { from: name, img, x: e.clientX, y: e.clientY, moved: false, wasSelected };
  els.board.setPointerCapture(e.pointerId);
});
els.board.addEventListener('pointermove', (e) => {
  if (drawing) {
    const to = sqAt(e.clientX, e.clientY);
    if (to && to !== drawing.to) { drawing.to = to; renderShapes(); }
    return;
  }
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  drag.img.classList.add('drag');
  drag.img.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
});
els.board.addEventListener('pointerup', (e) => {
  if (drawing) {
    const to = sqAt(e.clientX, e.clientY);
    const d = drawing; drawing = null;
    if (to) toggleShape({ from: d.from, to, color: d.color });
    renderShapes();
    return;
  }
  if (!drag) return;
  const d = drag; drag = null;
  d.img.style.transition = 'none';
  d.img.classList.remove('drag');
  d.img.style.transform = '';
  if (mode === 'editor') return editorDrop(d, sqAt(e.clientX, e.clientY));
  if (!d.moved) { if (d.wasSelected) { selected = null; render(); } return; }
  const target = sqAt(e.clientX, e.clientY);
  if (target && target !== d.from) {
    dropAt = { from: d.from, to: target };
    if (!tryUserMove(d.from, target)) render();
    dropAt = null;
  } else render();
});
els.board.addEventListener('pointercancel', () => {
  drawing = null;
  if (drag) { drag.img.classList.remove('drag'); drag.img.style.transform = ''; drag = null; render(); }
});

// ---------- board editor ----------
const TOOLS = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP', 'move', 'trash'];
function loadEditor(fen) {
  const p = parseFen(fen);
  ed.board = p.board; ed.turn = p.turn; ed.castling = p.castling === '-' ? '' : p.castling;
  // en passant and the move counters only make sense for exactly this position: dropped once it is changed
  ed.same = null;
  const f = editorFen().split(' ');
  ed.same = { key: f[0] + f[1], rest: `${p.ep || '-'} ${p.half} ${p.full}` };
}
function editorFen() {
  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '', empty = 0;
    for (const f of FILES) {
      const pc = ed.board[f + r];
      if (!pc) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += pc[0] === 'w' ? pc[1] : pc[1].toLowerCase();
    }
    rows.push(row + (empty || ''));
  }
  const ok = { K: ed.board.e1 === 'wK' && ed.board.h1 === 'wR', Q: ed.board.e1 === 'wK' && ed.board.a1 === 'wR', k: ed.board.e8 === 'bK' && ed.board.h8 === 'bR', q: ed.board.e8 === 'bK' && ed.board.a8 === 'bR' };
  const cr = 'KQkq'.split('').filter((c) => ed.castling.includes(c) && ok[c]).join('') || '-';
  const rest = ed.same?.key === rows.join('/') + ed.turn ? ed.same.rest : '- 0 1';
  return `${rows.join('/')} ${ed.turn} ${cr} ${rest}`;
}
function editorProblem() {
  const pcs = Object.entries(ed.board);
  const count = (pc) => pcs.filter(([, p]) => p === pc).length;
  if (count('wK') !== 1 || count('bK') !== 1) return 'Each side needs exactly one king.';
  if (pcs.some(([sq, p]) => p[1] === 'P' && (sq[1] === '1' || sq[1] === '8'))) return 'Pawns cannot stand on the first or last rank.';
  if (pcs.length > 32) return 'Too many pieces.';
  const fen = editorFen();
  if (!rules(fen, []).ok) return 'This position is not legal.';
  const other = `${fen.split(' ')[0]} ${ed.turn === 'w' ? 'b' : 'w'} - - 0 1`;
  if (rules(other, []).check) return `${ed.turn === 'w' ? 'Black' : 'White'} is in check, but it is ${ed.turn === 'w' ? "White's" : "Black's"} move.`;
  return null;
}
function renderEditor() {
  drawPieces(ed.board, false);
  for (const el of Object.values(squares)) { el.classList.remove('last', 'sel', 'check'); el.querySelectorAll('.dot').forEach((n) => n.remove()); }
  els.board.classList.remove('busy');
  renderShapes();
  $('palette').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === ed.tool)));
  $('stm').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === ed.turn)));
  document.querySelectorAll('[data-cr]').forEach((c) => { c.checked = ed.castling.includes(c.dataset.cr); });
  const fen = editorFen();
  if (document.activeElement !== $('fen')) $('fen').value = fen;
  const problem = rulesMod ? editorProblem() : null;
  $('ed-msg').textContent = problem || '';
  ['ed-play-w', 'ed-play-b', 'ed-analyze'].forEach((id) => ($(id).disabled = !!problem));
}
function buildPalette() {
  const pal = $('palette');
  pal.innerHTML = '';
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.tool = t;
    if (t === 'move') { b.textContent = 'Move'; b.className = 'txt'; b.setAttribute('aria-label', 'Move pieces'); }
    else if (t === 'trash') { b.textContent = 'Erase'; b.className = 'txt'; b.setAttribute('aria-label', 'Erase pieces'); }
    else { b.innerHTML = `<img src="${pieceSrc(t)}" alt="">`; b.setAttribute('aria-label', `${t[0] === 'w' ? 'White' : 'Black'} ${{ K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' }[t[1]]}`); }
    b.onclick = () => { ed.tool = t; renderEditor(); };
    pal.appendChild(b);
  }
}
function editorDown(e, name) {
  e.preventDefault();
  if (e.button === 2) { delete ed.board[name]; return renderEditor(); }
  if (e.button !== 0) return;
  const pc = ed.board[name];
  if (ed.tool === 'trash') { delete ed.board[name]; return renderEditor(); }
  if (ed.tool !== 'move' && pc !== ed.tool) {
    if (ed.tool[1] === 'K') for (const [sq, p] of Object.entries(ed.board)) if (p === ed.tool) delete ed.board[sq]; // one king per side
    ed.board[name] = ed.tool;
    return renderEditor();
  }
  if (!pc) return;
  const img = squares[name].querySelector('.pc:not(.ghost)');
  if (!img) return;
  drag = { from: name, img, x: e.clientX, y: e.clientY, moved: false, removeOnClick: ed.tool !== 'move' };
  els.board.setPointerCapture(e.pointerId);
}
function editorDrop(d, target) {
  if (!d.moved) { if (d.removeOnClick) delete ed.board[d.from]; return renderEditor(); }
  const pc = ed.board[d.from];
  delete ed.board[d.from];
  if (target) ed.board[target] = pc; // dropped off the board: removed
  renderEditor();
}
$('stm').querySelectorAll('button').forEach((b) => (b.onclick = () => { ed.turn = b.dataset.c; renderEditor(); }));
document.querySelectorAll('[data-cr]').forEach((c) => (c.onchange = () => {
  const set = new Set(ed.castling.split(''));
  c.checked ? set.add(c.dataset.cr) : set.delete(c.dataset.cr);
  ed.castling = 'KQkq'.split('').filter((x) => set.has(x)).join('');
  renderEditor();
}));
$('fen').addEventListener('change', () => {
  const f = $('fen').value.trim().replace(/\s+/g, ' ');
  const parts = f.split(' ');
  if (parts[0].split('/').length !== 8 || !/^[pnbrqkPNBRQK1-8/]+$/.test(parts[0])) { $('ed-msg').textContent = 'That FEN could not be read.'; return; }
  loadEditor(cleanFen([parts[0], parts[1] || 'w', parts[2] || 'KQkq', parts[3] || '-', parts[4] || '0', parts[5] || '1'].join(' ')));
  $('fen').blur();
  renderEditor();
});
$('ed-start').onclick = () => { loadEditor(START); renderEditor(); };
$('ed-clear').onclick = () => { ed.board = {}; ed.castling = ''; renderEditor(); };
const editorStart = () => { const f = editorFen(); return f === START ? null : f; };
$('ed-play-w').onclick = () => startFrom(editorStart(), 'w');
$('ed-play-b').onclick = () => startFrom(editorStart(), 'b');
$('ed-analyze').onclick = () => openAnalysis(editorStart(), [], 0);

// ---------- sound (synthesised, no files) ----------
let audio = null;
function sound(kind) {
  if (!settings.sound) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = kind === 'end' ? 'sine' : 'triangle';
    o.frequency.setValueAtTime(kind === 'capture' ? 180 : kind === 'end' ? 520 : 320, t);
    o.frequency.exponentialRampToValueAtTime(kind === 'end' ? 260 : 90, t + (kind === 'end' ? 0.35 : 0.08));
    g.gain.setValueAtTime(kind === 'capture' ? 0.22 : 0.14, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'end' ? 0.4 : 0.09));
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + 0.45);
  } catch { /* no audio */ }
}

// ---------- modes ----------
function setMode(m) {
  if (m === 'editor') { const v = view(); loadEditor(rulesMod ? fenOf(v.start, v.moves) : START); }
  if (netLive() && (m === 'analysis' || m === 'editor')) { // no engine help while a friend waits for your move
    if (mode === 'play') { netSay('Analysis opens when this game is over.', 5000); return; }
    m = 'play';
  }
  const was = mode;
  mode = m;
  if (m !== 'play') stopPonder();
  document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
  document.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== m));
  $('moves').hidden = m === 'editor' || m === 'puzzle';
  $('status').hidden = m === 'editor' || m === 'puzzle';
  $('ideas').hidden = !ideasVisible();
  els.evalbar.hidden = !evalShown();
  document.querySelector('.over')?.remove();
  document.querySelector('.promo')?.remove();
  selected = null; drawing = null; shownKey = null; premove = null; look = null;
  resetEval();
  if (m === 'play') setFlip(vsEngine() ? game.user === 'b' : flipped);
  if (m === 'puzzle') { if (pz.cur) setFlip(pz.color === 'b'); else nextPuzzle(pz.wantId ?? null); }
  if (m === 'play' && game.result && was !== 'play') showOver();
  persist();
  render();
}
document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

function openAnalysis(start, moves, ply, you = null, src = '') {
  ana.you = you; ana.src = src;
  ana.start = start; ana.moves = moves.slice(); ana.main = []; ana.review = null; ana.ply = ply;
  setMode('analysis');
}
function analyzeGame() {
  if (netLive()) return;
  const fresh = !(ana.start === game.start && sameLine(ana.main, game.moves, Math.max(ana.main.length, game.moves.length)) && ana.review);
  if (fresh) { ana.start = game.start; ana.main = []; ana.review = null; }
  ana.you = vsEngine() ? game.user : null;
  ana.src = vsClone() ? 'vs Mihir' : online() ? 'vs a friend' : vsEngine() ? `vs Tesseract level ${game.level}` : '';
  ana.moves = game.moves.slice(); ana.ply = ana.moves.length;
  setMode('analysis');
}
// coming from lower down the page (Analysis tools, editor, review): bring the board back into view
function showBoard() {
  if (els.board.getBoundingClientRect().top < 60) $('play').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}
const wantOpp = () => (settings.opp === 'human' && settings.friend === 'online' ? 'online' : settings.opp);
function startFrom(start, user) {
  thinkToken++;
  stopPonder();
  if (thinking && vsTess()) dropSearch();
  thinking = false;
  premove = null;
  if (start && wantOpp() === 'online') { settings.friend = 'here'; buildOpp(); } // online games start from the normal position
  const opp = wantOpp();
  leaveRoom();
  game.start = start; game.moves = []; game.user = opp === 'human' ? 'w' : user; game.level = settings.level; game.opp = opp;
  game.seed = Math.floor(Math.random() * 2e9);
  game.tc = tcOf(settings.tc);
  game.clock = game.tc ? { w: game.tc.base, b: game.tc.base } : null;
  game.clockHist = [];
  game.recorded = false;
  game.turnStart = Date.now();
  game.result = rulesMod ? outcome(start, []) : null;
  mode = 'play';
  flipped = opp === 'human' ? false : user === 'b';
  els.evalbar.classList.toggle('flipped', flipped);
  buildBoard();
  if (engineReady) send('ucinewgame');
  lastInfo = null;
  setMode('play');
  if (game.result) showOver(); // the position is already over (mate or stalemate)
  showBoard();
  maybeEngineMove();
}

// ---------- controls ----------
function newGame() {
  startFrom(null, settings.side === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : settings.side);
}

// against Tesseract there must be a move of yours to take back (not only its first move)
function canTakeBack() {
  if (online()) return false;
  if (!game.moves.length) return false;
  if (!vsEngine()) return true;
  const first = turnAt(game.start, []);
  return game.moves.some((_, i) => (i % 2 === 0 ? first : first === 'w' ? 'b' : 'w') === game.user);
}
function undo() {
  if (thinking || !canTakeBack()) return;
  stopPonder();
  document.querySelector('.over')?.remove();
  document.querySelector('.promo')?.remove();
  game.result = null; game.recorded = false;
  look = null;
  premove = null;
  const back = () => { game.moves.pop(); const c = game.clockHist?.pop(); if (c && game.clock) game.clock = c; };
  back();
  // against Tesseract, take back to the last position where it was your move
  if (vsEngine() && turnAt(game.start, game.moves) !== game.user && game.moves.length) back();
  game.turnStart = Date.now();
  selected = null;
  persist();
  render();
  maybeEngineMove();
}

function levelLabel() {
  const lv = LEVELS[settings.level - 1];
  els.lvlOut.textContent = `Level ${lv.n}` + (lv.elo ? ` · about ${lv.elo}` : '') + (game.moves.length && !game.result && game.level !== settings.level ? ' · next game' : '');
}
function buildLevels() {
  els.levels.innerHTML = '';
  for (const lv of LEVELS) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = lv.n;
    b.setAttribute('aria-pressed', String(lv.n === settings.level));
    b.setAttribute('aria-label', `Level ${lv.n}`);
    b.onclick = () => {
      settings.level = lv.n;
      if (!game.moves.length || game.result) game.level = lv.n;
      buildLevels();
      persist();
      requestIdeas();
    };
    els.levels.appendChild(b);
  }
  levelLabel();
}
function buildSide() {
  els.side.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.side === settings.side));
    b.onclick = () => { settings.side = b.dataset.side; buildSide(); persist(); };
  });
}
// switching opponent starts a new game at once, so the fields always follow the game on the board
function showOppFields() {
  $('side-field').hidden = !vsEngine() || (online() && !!game.code);
  $('level-field').hidden = !vsTess();
  $('clone-note').hidden = !vsClone();
}
function buildOpp() {
  $('opp').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.opp === settings.opp));
    b.onclick = () => {
      if (b.dataset.opp !== settings.opp && !leaveOk()) return;
      settings.opp = b.dataset.opp;
      buildOpp(); persist();
      if (game.opp !== wantOpp()) newGame(); // switching opponent starts a fresh game right away
    };
  });
  $('friend').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.friend === settings.friend));
    b.onclick = () => {
      settings.friend = b.dataset.friend;
      buildOpp(); persist();
      if (game.opp !== wantOpp()) newGame();
    };
  });
  showOppFields();
  // a visible way to the "Inside the engine / Mihir bot" sections from the panel
  const more = $('opp-more');
  more.hidden = settings.opp === 'human';
  more.href = settings.opp === 'clone' ? '#mihir' : '#engine';
  more.textContent = settings.opp === 'clone' ? 'How the Mihir bot works ↓' : 'How Tesseract works ↓';
}
function buildTc() {
  const box = $('tc');
  box.innerHTML = '';
  for (const id of TCS) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = id === '0' ? '∞' : id;
    b.setAttribute('aria-label', tcName(id));
    b.title = tcName(id);
    b.setAttribute('aria-pressed', String(id === settings.tc));
    b.onclick = () => { settings.tc = id; buildTc(); persist(); if (!game.moves.length || game.result) newGame(); else setStatus('The new time control starts with your next game. Press New game to start now.', 'you'); };
    box.appendChild(b);
  }
  $('tc-out').textContent = tcName(settings.tc) + (game.moves.length && !game.result && tcOf(settings.tc)?.base !== game.tc?.base ? ' · next game' : '');
}
function buildIdeasControls() {
  const box = $('lines');
  box.innerHTML = '';
  for (let n = 1; n <= 5; n++) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.n = n; b.textContent = n;
    b.setAttribute('aria-label', `${n} line${n > 1 ? 's' : ''}`);
    b.onclick = () => { settings.lines = n; persist(); requestIdeas(); renderIdeas(); };
    box.appendChild(b);
  }
  $('who').querySelectorAll('button').forEach((b) => (b.onclick = () => { settings.ideasWho = b.dataset.who; ideas.want = null; if (ideas.busy) haltIdeas(); evalw.shown = null; persist(); render(); }));
  $('strength').querySelectorAll('button').forEach((b) => (b.onclick = () => { if (mode === 'analysis') settings.aStrength = b.dataset.s; else settings.strength = b.dataset.s; persist(); requestIdeas(); renderIdeas(); }));
  const setIdeas = (on) => {
    settings.ideas = on; $('ideas-toggle').setAttribute('aria-pressed', String(on));
    // the eval bar follows the ideas switch (it can still be toggled on its own afterwards)
    settings.showEval = on; els.evalbar.hidden = !evalShown(); syncEvalToggles(); evalw.shown = null;
    persist(); render();
  };
  $('ideas-toggle').setAttribute('aria-pressed', String(settings.ideas));
  $('ideas-toggle').onclick = () => setIdeas(!settings.ideas);
  $('ideas-off').onclick = () => setIdeas(false);
}

function applyTheme() {
  const t = THEMES.find((x) => x.id === settings.theme) || THEMES[0];
  document.documentElement.style.setProperty('--sq-light', t.light);
  document.documentElement.style.setProperty('--sq-dark', t.dark);
}
function buildStyle() {
  els.themes.innerHTML = '';
  for (const t of THEMES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `${t.name} board`);
    b.title = t.name;
    b.setAttribute('aria-pressed', String(t.id === settings.theme));
    b.innerHTML = `<i style="background:${t.light}"></i><i style="background:${t.dark}"></i><i style="background:${t.dark}"></i><i style="background:${t.light}"></i>`;
    b.onclick = () => { settings.theme = t.id; applyTheme(); buildStyle(); persist(); };
    els.themes.appendChild(b);
  }
  els.sets.innerHTML = '';
  for (const s of SETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(s.id === settings.set));
    b.innerHTML = `<img src="/pieces/${s.id}/wN.svg" alt="" loading="lazy">${s.name}`;
    b.onclick = () => { settings.set = s.id; buildStyle(); buildPalette(); persist(); render(); };
    els.sets.appendChild(b);
  }
}

const flip = () => { setFlip(!flipped); render(); };
$('new').onclick = () => (online() && !game.code ? hostGame() : newGame());
$('undo').onclick = undo;
$('flip').onclick = flip;
$('a-flip').onclick = flip;
$('resign').onclick = () => {
  if (game.result || (!game.moves.length && !online())) return;
  if (online()) { if (confirm('Resign this game?') && !netSend({ t: 'resign', n: game.n })) netSay('Not connected. Try again in a moment.', 4000); return; }
  const loser = vsEngine() ? game.user : turnAt(game.start, game.moves);
  look = null;
  game.result = { winner: loser === 'w' ? 'b' : 'w', why: 'resignation' };
  premove = null;
  thinkToken++;
  stopPonder();
  if (thinking && vsTess()) dropSearch();
  thinking = false;
  persist(); render(); showOver();
};
$('to-analysis').onclick = analyzeGame;
$('to-review').onclick = () => { if (game.moves.length) { analyzeGame(); startReview(); } };
$('review-btn').onclick = startReview;
$('back-main').onclick = () => {
  let k = 0;
  while (k < ana.ply && ana.moves[k] === ana.main[k]) k++;
  ana.moves = ana.main.slice(); ana.ply = k;
  selected = null; persist(); render();
};
$('import-go').onclick = () => {
  if (!rulesMod) return;
  const res = readGame($('import-text').value);
  const msg = $('import-msg');
  if (res.error) { msg.textContent = res.error; msg.className = 'import-msg bad'; return; }
  openAnalysis(res.start, res.moves, 0);
  ana.ply = res.moves.length;
  msg.textContent = res.warning || res.note || (res.moves.length ? `Imported ${res.moves.length} ${res.moves.length === 1 ? 'move' : 'moves'}.` : 'Position loaded.');
  msg.className = 'import-msg' + (res.warning ? ' bad' : '');
  $('import').open = false;
  persist(); render();
};

const lichessFenUrl = (fen) => 'https://lichess.org/analysis/standard/' + fen.replace(/ /g, '_');
const lichessUrl = () => (game.start ? lichessFenUrl(fenOf(game.start, game.moves)) : 'https://lichess.org/analysis/pgn/' + encodeURIComponent(numbered(START, game._sans || [])));
$('analyze').onclick = () => window.open(lichessUrl(), '_blank', 'noopener');
$('a-lichess').onclick = () => { const v = view(); window.open(lichessFenUrl(fenOf(v.start, v.moves)), '_blank', 'noopener'); };
async function copyText(btn, text, label) {
  try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch { btn.textContent = 'Copy failed'; }
  setTimeout(() => (btn.textContent = label), 1500);
}
$('a-fen').onclick = () => { const v = view(); copyText($('a-fen'), fenOf(v.start, v.moves), 'Copy FEN'); };
$('a-play').onclick = () => {
  const v = view();
  const fen = fenOf(v.start, v.moves);
  startFrom(fen === START ? null : fen, turnAt(v.start, v.moves));
};
$('a-edit').onclick = () => setMode('editor');
function pgnText(start, moves, white, black, res) {
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const setup = start ? `[SetUp "1"]\n[FEN "${start}"]\n` : '';
  return `[Event "Casual game"]\n[Site "tesseract-chess.pages.dev"]\n[Date "${date}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${res}"]\n${setup}\n${numbered(start || START, sanList(start, moves))} ${res}\n`;
}
const resultCode = (r) => (!r ? '*' : r.winner === 'w' ? '1-0' : r.winner === 'b' ? '0-1' : '1/2-1/2');
$('copy-pgn').onclick = () => {
  const eng = vsClone() ? 'Mihir (clone)' : online() ? 'Friend' : `${engineName} (level ${game.level})`;
  const w = !vsEngine() ? 'White' : game.user === 'w' ? 'You' : eng, b = !vsEngine() ? 'Black' : game.user === 'b' ? 'You' : eng;
  copyText($('copy-pgn'), pgnText(game.start, game.moves, w, b, resultCode(game.result)), 'Copy PGN');
};
$('a-pgn').onclick = () => copyText($('a-pgn'), pgnText(ana.start, ana.moves, '?', '?', '*'), 'Copy PGN');
// share links: /#fen=<FEN with _>&moves=e2e4.e7e5&ply=2   or   /#puzzle=12
const shareUrl = (start, moves, ply) => {
  const q = new URLSearchParams();
  if (start) q.set('fen', start.replace(/ /g, '_'));
  if (moves.length) q.set('moves', moves.join('.'));
  if (ply !== moves.length) q.set('ply', String(ply));
  return `${location.origin}/#${q.toString()}`;
};
$('share-game').onclick = () => copyText($('share-game'), shareUrl(game.start, game.moves, game.moves.length), 'Copy link');
$('a-share').onclick = () => copyText($('a-share'), shareUrl(ana.start, ana.moves, ana.ply), 'Copy link');
function readHash() {
  const h = location.hash.slice(1);
  if (!h) return false;
  const q = new URLSearchParams(h);
  if (!['puzzle', 'game', 'fen', 'moves'].some((k) => q.has(k))) return false; // a link to a section of the page keeps its address
  history.replaceState(null, '', location.pathname + location.search);
  if (q.has('puzzle')) { if (pz.practice) { pz.practice = false; pz.queue = pz.cur = null; } pz.wantId = Math.max(0, (parseInt(q.get('puzzle'), 10) || 1) - 1); setMode('puzzle'); if (pz.list) nextPuzzle(pz.wantId); return true; }
  if (q.has('game')) { const code = readCode(q.get('game')); if (code) joinGame(code); else netSay('That game link is not complete.', 6000); return !!code; }
  if (!q.has('fen') && !q.has('moves')) return false;
  let start = q.has('fen') ? q.get('fen').replace(/_/g, ' ').trim() : null;
  if (start === 'startpos' || start === START) start = null;
  if (start && (start.split(' ').length < 4 || fenProblem(start))) return false;
  if (start) start = cleanFen(start);
  const moves = [];
  for (const m of (q.get('moves') || '').split('.').filter(Boolean)) {
    if (!rules(start, moves).moves.includes(m)) break;
    moves.push(m);
  }
  const ply = q.has('ply') ? Math.max(0, Math.min(moves.length, parseInt(q.get('ply'), 10) || 0)) : moves.length;
  openAnalysis(start === START ? null : start, moves, ply);
  return true;
}

const nav = (ply) => { ana.ply = Math.max(0, Math.min(ana.moves.length, ply)); selected = null; persist(); render(); };
// Play: step back through the game without changing it
function lookAt(ply) {
  const n = game.moves.length;
  look = ply === null || ply >= n ? null : Math.max(0, ply);
  selected = null;
  document.querySelector('.promo')?.remove();
  render();
}
const lookBy = (d) => lookAt((look ?? game.moves.length) + d);
$('g-first').onclick = () => lookAt(0);
$('g-prev').onclick = () => lookBy(-1);
$('g-next').onclick = () => lookBy(1);
$('g-last').onclick = () => lookAt(null);
$('nav-first').onclick = () => nav(0);
$('nav-prev').onclick = () => nav(ana.ply - 1);
$('nav-next').onclick = () => nav(ana.ply + 1);
$('nav-last').onclick = () => nav(ana.moves.length);
document.addEventListener('keydown', (e) => {
  if ((mode !== 'analysis' && mode !== 'play') || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select')) return;
  const a = mode === 'analysis';
  if (!a && !game.moves.length) return;
  if (e.key === 'ArrowLeft') a ? nav(ana.ply - 1) : lookBy(-1);
  else if (e.key === 'ArrowRight') a ? nav(ana.ply + 1) : lookBy(1);
  else if (e.key === 'Home') a ? nav(0) : lookAt(0);
  else if (e.key === 'End') a ? nav(ana.moves.length) : lookAt(null);
  else return;
  e.preventDefault();
});
const syncEvalToggles = () => document.querySelectorAll('.eval-toggle').forEach((b) => b.setAttribute('aria-pressed', String(settings.showEval)));
document.querySelectorAll('.eval-toggle').forEach((b) => (b.onclick = () => {
  settings.showEval = !settings.showEval;
  els.evalbar.hidden = !evalShown();
  evalw.shown = null; requestEval();
  syncEvalToggles(); persist();
}));
syncEvalToggles();
els.coords.checked = settings.coords;
els.coords.onchange = () => { settings.coords = els.coords.checked; buildBoard(); render(); persist(); };
els.sound.checked = settings.sound;
els.sound.onchange = () => { settings.sound = els.sound.checked; persist(); };
$('copy-build').onclick = () => copyText($('copy-build'), $('build-cmd').textContent, 'Copy');
$('copy-build-mihir').onclick = () => copyText($('copy-build-mihir'), $('build-cmd-mihir').textContent, 'Copy');

// ---------- online friend games: the game lives on the server (see online.js), this keeps the page in step ----------
const QUICK = ['Hi!', 'Good luck!', 'Nice move!', 'Oops', 'Thinking…', 'Good game!', 'Thanks!', 'Rematch?']; // same order as the server counts them
const room = { here: {}, draw: null, rematch: null, pending: null, busy: false, muted: false, note: '', noteT: 0, sayT: 0 };
const friendColor = () => (game.user === 'w' ? 'b' : 'w');
const roomUrl = () => `${location.origin}/#game=${game.code}`;

function netSay(text, ms = 0) { // a line above the buttons; stays until replaced unless ms is given
  clearTimeout(room.noteT);
  room.note = text;
  if (ms) room.noteT = setTimeout(() => { room.note = ''; renderNet(); }, ms);
  renderNet();
}
const leaveOk = () => !netLive() || confirm('Leave this online game?\n\nIt is not over: your clock keeps running, and you can come back with the same link.');
function leaveRoom() {
  if (online() && game.code && !game.live) netSend({ t: 'cancel' });
  disconnect();
  Object.assign(room, { here: {}, draw: null, rematch: null, pending: null, muted: false, note: '' });
  Object.assign(game, { code: null, n: 0, live: false });
  $('chat-list').innerHTML = ''; $('say').hidden = true;
}
async function hostGame() {
  if (room.busy) return;
  room.busy = true; netSay('');
  const res = await createGame(settings.tc, settings.side);
  room.busy = false;
  if (!online() || game.code) return; // moved on while waiting
  if (res.error) return netSay(res.error);
  game.code = res.code;
  persist(); connect(res.code); render();
}
function joinGame(code) {
  if (online() && game.code === code && net.code === code && net.state !== 'elsewhere') return;
  if (!leaveOk()) return;
  settings.opp = 'human'; settings.friend = 'online';
  startFrom(null, 'w');
  game.code = code;
  buildOpp(); persist(); connect(code); render();
}
function sendMove(m) {
  room.pending = { m, ply: game.moves.length - 1 };
  room.draw = null;
  netSend({ t: 'move', m, ply: room.pending.ply, n: game.n }); // if this fails, it is sent again after reconnecting
}
function askRematch() {
  if (!netSend({ t: 'rematch', n: game.n })) netSay(net.state === 'connecting' ? 'Not connected. Try again in a moment.' : 'This game is closed. Press New game to start another.', 5000);
}
net.on = (m) => {
  if (!online()) return;
  if (m.t === 'said') return heardChat(m);
  if (m.t === 'slow') return netSay('Slow down a little.', 3000);
  if (m.t === 'no') { room.pending = null; return; }
  if (m.t === 'state') return netState(m);
  if (net.state === 'full' || (net.state === 'gone' && !game.result)) { // cannot get in: back to the start of the form
    const why = net.state === 'full' ? 'That game already has two players.' : 'No game with that code. It may have been closed.';
    leaveRoom(); persist(); render(); netSay(why);
    return;
  }
  render();
};
function netState(m) {
  Object.assign(room, { here: m.here, draw: m.draw, rematch: m.rematch });
  if (!m.started) { game.user = m.you; setFlip(m.you === 'b'); persist(); return render(); }
  if (!game.live || game.n !== m.n) { // the game begins (or a rematch, or we return to one on a new device)
    const again = !!game.live;
    Object.assign(game, { start: null, moves: m.moves.slice(), user: m.you, live: true, n: m.n, tc: m.tc, clockHist: [], recorded: false, result: null, seed: Math.floor(Math.random() * 2e9) });
    room.pending = null; premove = null; selected = null; look = null;
    document.querySelector('.over')?.remove();
    if (mode !== 'play') setMode('play');
    setFlip(m.you === 'b');
    netSay('');
    if (!m.moves.length) { sound('move'); showBoard(); if (again) chatLine(null, 'New game: colors swapped.'); }
  }
  const p = room.pending;
  if (p && m.moves.length === p.ply && !m.result) { // our last move has not arrived yet
    if (m.first) netSend({ t: 'move', m: p.m, ply: p.ply, n: game.n });
    return render();
  }
  room.pending = null;
  game.clock = m.clock; game.turnStart = Date.now();
  const mine = game.moves.length, next = m.moves[mine];
  if (m.moves.length === mine + 1 && sameLine(game.moves, m.moves, mine) && !game.result) {
    play(next); // the friend's move, with its sound and slide
    game.clock = m.clock; game.turnStart = Date.now();
    if (premove) setTimeout(runPremove, 60);
  } else if (m.moves.length !== mine || !sameLine(game.moves, m.moves, mine)) {
    game.moves = m.moves.slice(); selected = null; premove = null; look = null;
    document.querySelector('.promo')?.remove();
  }
  const was = game.result;
  if (m.result && (!was || was.winner !== m.result.winner || was.why !== m.result.why)) {
    if (was) game.recorded = false;
    game.result = m.result; premove = null; selected = null; look = null;
    if (mode === 'play') sound('end');
    persist(); render(); showOver(); recordGame();
    return;
  }
  if (!m.result && was) { game.result = null; document.querySelector('.over')?.remove(); }
  persist(); render();
}
function netStatus() {
  if (!game.code) return ['Create a game link, or enter a code', ''];
  if (net.state === 'elsewhere') return ['This game is open in another tab', ''];
  if (net.state !== 'on') return [game.live ? 'Reconnecting…' : 'Connecting…', 'thinking'];
  if (!game.live) return ['Waiting for your friend to join', 'thinking'];
  return turnAt(game.start, game.moves) === game.user ? ['Your move', 'you'] : ["Your friend's move", 'you'];
}
function renderNet() {
  const on = online(), idle = on && !game.code, wait = on && !!game.code && !game.live, live = netLive(), over = on && !!game.live && !!game.result;
  const up = net.state === 'on', other = friendColor();
  $('friend-field').hidden = settings.opp !== 'human' || (on && !!game.code);
  $('tc').closest('.field').hidden = on && !!game.code;
  $('net-wait').hidden = !wait;
  if (wait) { $('net-link').value = roomUrl(); $('net-code').textContent = game.code.toUpperCase(); }
  $('net-join').hidden = !idle;
  $('new').hidden = live;
  $('new').disabled = room.busy;
  $('new').textContent = idle ? (room.busy ? 'Creating…' : 'Create game link') : wait ? 'Cancel' : 'New game';
  $('new').className = 'pill ' + (wait || over ? 'pill-outline' : 'pill-light');
  $('undo').hidden = on;
  $('rematch').hidden = !over;
  $('rematch').disabled = !up || room.rematch === game.user;
  $('rematch').textContent = room.rematch === game.user ? 'Rematch asked' : room.rematch === other ? 'Accept rematch' : 'Rematch';
  $('play-actions').hidden = live;
  $('resign').hidden = on && !live;
  $('draw').hidden = !live;
  $('play-quick').className = 'quick ' + (on ? 'three' : 'four');
  $('draw').disabled = !live || !up || !game.moves.length || room.draw === game.user;
  $('draw').lastChild.textContent = room.draw === game.user ? 'Draw offered' : 'Offer draw';
  document.querySelector('[data-pane="play"] .eval-toggle').hidden = live;
  $('ideas-toggle').hidden = live;
  els.evalbar.hidden = !evalShown(); // goes away when an online game starts, comes back when it ends
  for (const id of ['to-analysis', 'to-review', 'analyze']) $(id).hidden = live;
  const again = document.querySelector('.over [data-a="again"]');
  if (again && on) { again.textContent = $('rematch').textContent; again.disabled = $('rematch').disabled; }
  // offers from the friend
  const ask = live && room.draw === other ? 'Your friend offers a draw.' : over && room.rematch === other ? 'Your friend wants a rematch.' : '';
  $('net-offer').hidden = !ask;
  $('net-offer').firstChild.textContent = ask;
  $('offer-no').hidden = over;
  // one line for whatever needs attention
  let note = room.note;
  if (!note && on && game.live && net.state === 'elsewhere') note = 'This game is open in another tab or window. ';
  if (!note && live && up && !room.here[other]) note = `Your friend is disconnected. They can come back with the same link${game.tc && game.moves.length ? '; the clocks keep running' : ''}.`;
  if (!note && over && up && !room.here[other]) note = 'Your friend has left.';
  const box = $('net-note');
  if (box.dataset.text !== note) {
    box.dataset.text = note; box.textContent = note;
    if (note && net.state === 'elsewhere' && !room.note) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'link'; b.textContent = 'Play here'; b.onclick = () => connect(game.code);
      box.appendChild(b);
    }
  }
  box.hidden = !note;
  $('chat').hidden = !(on && game.live && mode === 'play');
  $('chat').querySelectorAll('.chat-quick button, form button').forEach((b) => (b.disabled = !up));
}
function chatLine(from, text) {
  const li = document.createElement('li');
  if (from) {
    const b = document.createElement('b');
    b.textContent = from === game.user ? 'You' : 'Friend';
    li.className = from === game.user ? 'me' : '';
    li.append(b);
  }
  li.append(text);
  const list = $('chat-list');
  list.append(li);
  while (list.children.length > 100) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
}
function heardChat(m) {
  const text = m.k === undefined ? String(m.text) : QUICK[m.k];
  if (!text || (room.muted && m.from !== game.user)) return;
  chatLine(m.from, text);
  if (m.from === game.user || mode !== 'play') return;
  const say = $('say'); // also over the board for a moment: on a phone the chat is further down
  say.textContent = text.length > 90 ? text.slice(0, 88) + '…' : text;
  say.hidden = false;
  clearTimeout(room.sayT);
  room.sayT = setTimeout(() => { say.hidden = true; }, 4000);
}
QUICK.forEach((q, k) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = q;
  b.onclick = () => netSend({ t: 'quick', k });
  $('chat-quick').append(b);
});
$('chat-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('chat-text').value.trim();
  if (text && netSend({ t: 'chat', text })) $('chat-text').value = '';
};
$('chat-mute').onclick = () => {
  room.muted = !room.muted;
  $('chat-mute').textContent = room.muted ? 'Unmute friend' : 'Mute friend';
  $('chat-mute').setAttribute('aria-pressed', String(room.muted));
  if (room.muted) $('say').hidden = true;
};
$('net-copy').onclick = () => copyText($('net-copy'), roomUrl(), 'Copy link');
$('net-link').onfocus = () => $('net-link').select();
$('net-join').onsubmit = (e) => {
  e.preventDefault();
  const code = readCode($('join-code').value);
  if (!code) return netSay('A code has 6 letters and numbers.', 5000);
  $('join-code').value = '';
  joinGame(code);
};
$('rematch').onclick = askRematch;
$('draw').onclick = () => netSend({ t: 'draw', n: game.n });
$('offer-yes').onclick = () => (game.result ? askRematch() : netSend({ t: 'draw', n: game.n }));
$('offer-no').onclick = () => netSend({ t: 'nodraw', n: game.n });

// ---------- start ----------
applyTheme();
buildLevels();
buildSide();
buildOpp();
buildTc();
buildStyle();
buildPalette();
buildIdeasControls();
flipped = vsEngine() && game.user === 'b';
els.evalbar.classList.toggle('flipped', flipped);
buildBoard();
if (mode === 'puzzle') mode = 'play'; // puzzles open once the rules engine is ready
setMode(mode);

TesseractEngine({ locateFile: (p) => '/engine/' + p, print: () => {}, printErr: () => {} }).then((m) => {
  rulesMod = m;
  m.ccall('web_init', 'number', ['number'], [1]);
  // saved lines that no longer replay (e.g. from an older version) are dropped
  if ((game.start && fenProblem(game.start)) || !rules(game.start, game.moves).ok) { game.start = null; game.moves = []; game.result = null; }
  if ((ana.start && fenProblem(ana.start)) || !rules(ana.start, ana.moves).ok) { ana.start = null; ana.moves = []; ana.main = []; ana.review = null; ana.ply = 0; }
  ana.ply = Math.min(ana.ply, ana.moves.length);
  if (ana.review && !ana.review.done) { const keep = ana.moves; ana.moves = ana.main.slice(); ana.review = null; startReview(); ana.moves = keep; }
  if (!readHash()) {
    if (saved.mode === 'puzzle') setMode('puzzle');
    else render();
    if (online() && game.code) connect(game.code); // back in the game after a reload
  }
  if (game.result && mode === 'play') showOver();
  maybeEngineMove();
}).catch(() => setStatus('This browser cannot run WebAssembly, so the engine cannot load.', ''));
window.addEventListener('hashchange', () => { if (rulesMod) readHash(); });
startWorker();
startIdeasWorker();
setInterval(() => { levelLabel(); if (mode === 'play') $('tc-out').textContent = tcName(settings.tc) + (game.moves.length && !game.result && settings.tc !== (game.tc ? `${game.tc.base / 60000}+${game.tc.inc / 1000}` : '0') ? ' · next game' : ''); }, 1000);

// Reset everything: forget all saved settings, the game, analysis and puzzle progress, then reload
$('reset-all').onclick = () => {
  const ok = confirm('Reset everything?\n\nThis clears your puzzle rating and solved puzzles, your saved mistakes, your game history, the current game and analysis, and all settings (level, time control, board, pieces, sounds). It cannot be undone.');
  if (!ok) return;
  resetting = true;
  try { localStorage.removeItem(SAVE_KEY); localStorage.removeItem(PZ_KEY); localStorage.removeItem(HIST_KEY); localStorage.removeItem(MIS_KEY); forgetKeys(); } catch { /* ignore */ }
  location.replace(location.pathname);
};

// phone menu: close after picking a link or tapping elsewhere
$('mnav').querySelectorAll('a').forEach((a) => a.addEventListener('click', () => $('mnav').removeAttribute('open')));
document.addEventListener('click', (e) => { if (!e.target.closest('#mnav')) $('mnav').removeAttribute('open'); });

// ---------- game history: finished games, newest first, kept in this browser ----------
function loadHist() { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch { return []; } } // hoisted: showOver can run during start-up
function recordGame() {
  if (!game.result || !game.moves.length || resetting || game.recorded) return; // once per finish: not again on reload or after Clear history
  game.recorded = true;
  persist();
  const list = loadHist().filter((g) => g.id !== game.seed); // a game finished again after a take back replaces its entry
  list.unshift({
    id: game.seed, t: Date.now(), start: game.start, moves: game.moves.slice(), user: game.user, opp: game.opp,
    level: game.level, tc: game.tc ? `${game.tc.base / 60000}+${game.tc.inc / 1000}` : null, result: game.result,
  });
  try { localStorage.setItem(HIST_KEY, JSON.stringify(list.slice(0, 100))); } catch { /* full */ }
  renderHistory();
}
function renderHistory() {
  const list = loadHist();
  $('hist-count').textContent = list.length ? `(${list.length})` : '';
  $('hist-empty').hidden = list.length > 0;
  $('hist-clear').hidden = !list.length;
  const ol = $('hist-list');
  ol.innerHTML = '';
  for (const g of list) {
    const li = document.createElement('li');
    const vsT = g.opp !== 'human';
    const w = g.result.winner;
    const kind = w === null ? 'draw' : !vsT ? 'none' : w === g.user ? 'win' : 'loss';
    const tag = w === null ? 'Draw' : !vsT ? (w === 'w' ? '1–0' : '0–1') : w === g.user ? 'Win' : 'Loss';
    const n = Math.ceil(g.moves.length / 2);
    const when = new Date(g.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const row = document.createElement('button');
    row.type = 'button'; row.className = 'hist-row';
    row.title = 'Open in Analysis';
    row.innerHTML = '<b class="hist-tag"></b><span class="hist-main"><span class="hist-who"></span><span class="hist-meta"></span></span>';
    row.querySelector('.hist-tag').textContent = tag;
    row.querySelector('.hist-tag').classList.add('t-' + kind);
    row.querySelector('.hist-who').textContent = vsT ? `${g.user === 'w' ? 'White' : 'Black'} vs ${g.opp === 'clone' ? 'Mihir' : g.opp === 'online' ? 'a friend' : `Tesseract · level ${g.level}`}` : 'Friend game';
    row.querySelector('.hist-meta').textContent = `${n} ${n === 1 ? 'move' : 'moves'} · by ${g.result.why.replace(/ \(.*\)$/, '')}${g.tc ? ' · ' + g.tc : ''} · ${when}`;
    const whose = vsT ? [g.user, g.opp === 'clone' ? 'vs Mihir' : g.opp === 'online' ? 'vs a friend' : `vs Tesseract level ${g.level}`] : [];
    row.onclick = () => openAnalysis(g.start, g.moves, g.moves.length, ...whose);
    const rev = document.createElement('button');
    rev.type = 'button'; rev.className = 'hist-review'; rev.textContent = 'Review';
    rev.onclick = () => { openAnalysis(g.start, g.moves, g.moves.length, ...whose); startReview(); };
    li.append(row, rev);
    ol.appendChild(li);
  }
}
$('hist-clear').onclick = () => {
  if (!confirm('Clear your game history? This cannot be undone.')) return;
  try { localStorage.removeItem(HIST_KEY); } catch { /* ignore */ }
  renderHistory();
};
renderHistory();

// "Play Tesseract" / "Play the Mihir bot" buttons lower on the page
document.querySelectorAll('[data-play-opp]').forEach((btn) => (btn.onclick = () => {
  const b = document.querySelector(`#opp [data-opp="${btn.dataset.playOpp}"]`);
  document.querySelector('#modes [data-mode="play"]').click();
  if (b.getAttribute('aria-pressed') !== 'true') b.click(); // a game already going against this opponent stays
  $('play').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}));
