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
  level: saved.level ?? 4, side: saved.side ?? 'w', theme: saved.theme ?? 'slate', set: saved.set ?? 'cburnett',
  coords: saved.coords ?? true, sound: saved.sound ?? true, showEval: saved.showEval ?? false,
  ideas: saved.showIdeas ?? false, lines: saved.lines ?? 3, strength: saved.ideaStrength ?? 'full', aStrength: saved.aStrength ?? 'full',
};
// game: the game against Tesseract. start = FEN of a set-up position, or null for the normal start.
const game = { start: null, moves: [], user: 'w', level: settings.level, result: null, seed: Math.floor(Math.random() * 2e9) };
if (saved.game && Array.isArray(saved.game.moves)) Object.assign(game, saved.game);
// ana: the analysis board. ply = how many of its moves are on the board.
const ana = { start: null, moves: [], ply: 0 };
if (saved.ana && Array.isArray(saved.ana.moves)) Object.assign(ana, saved.ana);
// ed: the board editor
const ed = { board: {}, turn: 'w', castling: 'KQkq', tool: 'wP' };
let mode = ['play', 'analysis', 'editor'].includes(saved.mode) ? saved.mode : 'play';
let flipped = false;
const persist = () => {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify({ ...settings, ideaStrength: settings.strength, strength: undefined, showIdeas: settings.ideas, ideas: undefined, game, ana, mode: mode === 'editor' ? 'play' : mode })); } catch { /* private mode */ }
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
  if (after.check) san += after.moves.length ? '+' : '#';
  return san;
}
const sanList = (start, moves) => moves.map((m, i) => toSan(rules(start, moves.slice(0, i)), m, rules(start, moves.slice(0, i + 1))));

// "1. e4 e5 2. Nf3" (or "3... Nf6" when the position starts with Black to move)
function numbered(fen, sans) {
  const p = parseFen(fen);
  let n = p.full, black = p.turn === 'b', out = [];
  sans.forEach((s, i) => {
    if (!black) out.push(`${n}. ${s}`);
    else { out.push(i === 0 ? `${n}... ${s}` : s); n++; }
    black = !black;
  });
  return out.join(' ');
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

// what is on the board right now
const view = () => (mode === 'analysis' ? { start: ana.start, moves: ana.moves.slice(0, ana.ply) } : { start: game.start, moves: game.moves });

// ---------- game engine worker ----------
let worker = null, engineReady = false, thinking = false, thinkStart = 0, thinkToken = 0;
function startWorker() {
  if (worker) worker.terminate();
  engineReady = false; thinking = false;
  worker = new Worker('/js/engine-worker.js');
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { engineReady = true; maybeEngineMove(); render(); }
    else if (m.type === 'line') onEngineLine(m.line);
  };
  worker.onerror = () => setStatus('The engine could not start in this browser.', '');
}
const send = (cmd) => worker.postMessage(cmd);

let lastInfo = null;
function parseScore(line) {
  const cp = line.match(/ score cp (-?\d+)/), mate = line.match(/ score mate (-?\d+)/);
  return { cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null };
}
function onEngineLine(line) {
  if (line.startsWith('info depth')) {
    const d = line.match(/ depth (\d+)/);
    lastInfo = { depth: d ? +d[1] : 0, ...parseScore(line) };
    if (thinking && mode === 'play') setStatus(`Tesseract is thinking · depth ${lastInfo.depth}`, 'thinking');
  } else if (line.startsWith('bestmove')) {
    const best = line.split(' ')[1];
    const token = thinkToken;
    const wait = Math.max(0, 450 - (performance.now() - thinkStart)); // never answer instantly
    setTimeout(() => {
      if (token !== thinkToken || !thinking) return;
      thinking = false;
      if (lastInfo && mode === 'play') updateEval(lastInfo, engineColor());
      if (best && best !== '0000') play(best);
    }, wait);
  }
}

const engineColor = () => (game.user === 'w' ? 'b' : 'w');

function maybeEngineMove() {
  if (!engineReady || thinking || game.result || !rulesMod) return;
  if (turnAt(game.start, game.moves) !== engineColor()) return;
  thinking = true; thinkStart = performance.now(); thinkToken++; lastInfo = null;
  const lv = LEVELS[game.level - 1];
  send('setoption name MultiPV value 1');
  send(`setoption name WebLevel value ${game.level}`);
  send(`setoption name NoiseSeed value ${game.seed}`);
  send('position ' + posCmd(game.start, game.moves));
  send(`go movetime ${lv.ms}`);
  render();
}

// ---------- ideas: Tesseract's best lines for the position on the board (its own worker) ----------
const ideas = { worker: null, ready: false, busy: false, key: null, want: null, lines: [], depth: 0, fen: null, start: null, moves: [] };
function startIdeasWorker() {
  if (ideas.worker) ideas.worker.terminate();
  ideas.ready = false; ideas.busy = false; ideas.key = null;
  ideas.worker = new Worker('/js/engine-worker.js');
  ideas.worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { ideas.ready = true; runIdeas(); }
    else if (m.type === 'line') onIdeasLine(m.line);
  };
}
const ideasVisible = () => mode === 'analysis' || (mode === 'play' && settings.ideas);
const strengthSetting = () => (mode === 'analysis' ? settings.aStrength : settings.strength);
const ideasLevel = () => (strengthSetting() === 'full' ? 10 : mode === 'play' ? game.level : settings.level);
function requestIdeas() {
  if (!rulesMod) return;
  $('ideas').hidden = !ideasVisible();
  if (!ideasVisible()) { ideas.want = null; return; }
  const v = view();
  const want = posCmd(v.start, v.moves) + '|' + settings.lines + '|' + ideasLevel() + '|' + mode;
  if (want === ideas.want) { renderIdeas(); return; }
  ideas.want = want;
  ideas.start = v.start; ideas.moves = v.moves.slice(); ideas.fen = fenOf(v.start, v.moves);
  ideas.lines = []; ideas.depth = 0;
  renderIdeas();
  if (ideas.busy) startIdeasWorker(); // can't interrupt a search inside the worker: restart it
  else runIdeas();
}
function runIdeas() {
  if (!ideas.ready || !ideas.want || ideas.busy || ideas.key === ideas.want) return;
  ideas.key = ideas.want;
  const r = rules(ideas.start, ideas.moves);
  if (!r.moves.length) { renderIdeas(); renderShapes(); return; }
  const lvl = ideasLevel();
  const ms = lvl < 10 ? LEVELS[lvl - 1].ms : mode === 'analysis' ? 6000 : 2500;
  ideas.busy = true;
  const w = ideas.worker;
  w.postMessage(`setoption name MultiPV value ${settings.lines}`);
  w.postMessage(`setoption name WebLevel value ${lvl}`);
  w.postMessage(`setoption name NoiseSeed value ${game.seed}`);
  w.postMessage('position ' + posCmd(ideas.start, ideas.moves));
  w.postMessage(`go movetime ${ms}`);
}
function onIdeasLine(line) {
  if (line.startsWith('info depth') && line.includes(' pv ')) {
    const d = +(line.match(/ depth (\d+)/) || [0, 0])[1];
    const k = +(line.match(/ multipv (\d+)/) || [0, 1])[1];
    const pv = line.split(' pv ')[1].trim().split(' ');
    ideas.lines[k - 1] = { depth: d, ...parseScore(line), pv };
    ideas.depth = d;
    if (k === 1 && mode === 'analysis') updateEval(ideas.lines[0], ideas.fen.split(' ')[1]);
    scheduleIdeasRender();
  } else if (line.startsWith('bestmove')) {
    ideas.busy = false;
    scheduleIdeasRender();
    if (ideas.want !== ideas.key) runIdeas();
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
  if (box.hidden || mode === 'editor') return;
  const list = $('ideas-list');
  list.innerHTML = '';
  const lvl = ideasLevel();
  $('ideas-off').hidden = mode !== 'play';
  box.querySelector('[data-s="level"]').textContent = mode === 'play' ? `Level ${game.level} (your game)` : `Level ${settings.level}`;
  box.querySelectorAll('#strength button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === strengthSetting())));
  box.querySelectorAll('#lines button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.n === settings.lines)));
  if (!rulesMod || ideas.fen === null) return;
  const r = rules(ideas.start, ideas.moves);
  if (!r.moves.length) { list.innerHTML = '<li class="idea-note">No moves: the game is over in this position.</li>'; return; }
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
    if (settings.coords) {
      if (r === 0) el.insertAdjacentHTML('beforeend', `<span class="co f">${FILES[ff]}</span>`);
      if (f === 0) el.insertAdjacentHTML('beforeend', `<span class="co r">${rr + 1}</span>`);
    }
    squares[name] = el;
    els.board.appendChild(el);
  }
}

const pieceSrc = (pc) => `/pieces/${settings.set}/${pc}.svg`;
let selected = null, pendingAnim = null, shownKey = null;

function drawPieces(board) {
  for (const [name, el] of Object.entries(squares)) {
    const pc = board[name];
    const img = el.querySelector('.pc');
    if (pc) {
      if (img && img.dataset.pc === pc && img.src.endsWith(pieceSrc(pc))) continue;
      img?.remove();
      const n = document.createElement('img');
      n.className = 'pc'; n.src = pieceSrc(pc); n.alt = ''; n.draggable = false; n.dataset.pc = pc;
      el.appendChild(n);
    } else img?.remove();
  }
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
    el.classList.toggle('check', r.check && pos.board[name] === pos.turn + 'K');
    el.querySelectorAll('.dot').forEach((n) => n.remove());
  }
  if (selected) {
    for (const m of r.moves) if (m.startsWith(selected)) {
      const to = m.slice(2, 4);
      if (squares[to].querySelector('.dot')) continue;
      const dot = document.createElement('span');
      dot.className = 'dot' + (pos.board[to] ? ' cap' : '');
      squares[to].appendChild(dot);
    }
  }
  if (pendingAnim) {
    const { from, to } = pendingAnim; pendingAnim = null;
    const img = squares[to].querySelector('.pc');
    const a = squares[from].getBoundingClientRect(), b = squares[to].getBoundingClientRect();
    if (img && a.width && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      img.style.transition = 'none';
      img.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
      requestAnimationFrame(() => requestAnimationFrame(() => { img.style.transition = ''; img.style.transform = ''; }));
    }
  }
  els.board.classList.toggle('busy', mode === 'play' && (thinking || !!game.result));
  renderMoves();
  renderStatus();
  requestIdeas();
  renderShapes();
  $('undo').disabled = thinking || game.moves.length < 1 || !rulesMod;
  if (mode === 'analysis') {
    $('nav-first').disabled = $('nav-prev').disabled = ana.ply === 0;
    $('nav-next').disabled = $('nav-last').disabled = ana.ply >= ana.moves.length;
  }
}

function renderMoves() {
  if (!rulesMod) return;
  const start = mode === 'analysis' ? ana.start : game.start;
  const moves = mode === 'analysis' ? ana.moves : game.moves;
  const cur = mode === 'analysis' ? ana.ply - 1 : moves.length - 1;
  const sans = sanList(start, moves);
  const p = parseFen(fenOf(start, []));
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
        if (ply === cur) span.classList.add('cur');
        if (mode === 'analysis') { span.classList.add('click'); span.onclick = () => { ana.ply = ply + 1; selected = null; persist(); render(); }; }
      }
      li.appendChild(span);
    }
    els.movelist.appendChild(li);
  }
  els.movesEmpty.hidden = sans.length > 0;
  const curEl = els.movelist.querySelector('.cur');
  if (mode === 'play' || !curEl) els.moves.scrollTop = els.moves.scrollHeight;
  else curEl.scrollIntoView({ block: 'nearest' });
  if (mode === 'play') game._sans = sans;
}

function setStatus(text, kind) {
  els.statusText.textContent = text;
  els.status.className = 'status' + (kind ? ' ' + kind : '');
}

function renderStatus() {
  if (!rulesMod) return setStatus('Loading engine…', '');
  if (mode === 'analysis') {
    const v = view();
    const o = outcome(v.start, v.moves);
    if (o) return setStatus(o.winner === null ? `Draw by ${o.why}.` : `${o.winner === 'w' ? 'White' : 'Black'} wins by ${o.why}.`, '');
    return setStatus(`${turnAt(v.start, v.moves) === 'w' ? 'White' : 'Black'} to move`, 'you');
  }
  if (game.result) {
    const { winner, why } = game.result;
    const msg = winner === null ? `Draw by ${why}.` : winner === game.user ? `You win by ${why}.` : `Tesseract wins by ${why}.`;
    return setStatus(msg, '');
  }
  if (thinking) return setStatus(lastInfo ? `Tesseract is thinking · depth ${lastInfo.depth}` : 'Tesseract is thinking', 'thinking');
  if (!engineReady) return setStatus('Loading engine…', '');
  setStatus(turnAt(game.start, game.moves) === game.user ? 'Your move' : 'Waiting', 'you');
}

function showOver() {
  document.querySelector('.over')?.remove();
  if (!game.result || mode !== 'play') return;
  const { winner, why } = game.result;
  const head = winner === null ? 'Draw.' : winner === game.user ? 'You win.' : 'Tesseract wins.';
  const box = document.createElement('div');
  box.className = 'over';
  box.innerHTML = `<div><strong>${head}</strong><span>By ${why}, level ${game.level}.</span></div><div class="over-actions"><button type="button" class="pill pill-outline pill-sm" data-a="analyze">Analyze</button><button type="button" class="pill pill-light pill-sm" data-a="again">Play again</button></div>`;
  box.querySelector('[data-a="analyze"]').onclick = analyzeGame;
  box.querySelector('[data-a="again"]').onclick = newGame;
  els.board.parentElement.appendChild(box);
}

// ---------- evaluation bar ----------
function updateEval(info, color) {
  if (!info) return;
  let white;
  if (info.mate !== null) white = (info.mate > 0 ? 1 : -1) * 2000;
  else white = info.cp ?? 0;
  if (color === 'b') white = -white;
  const frac = 1 / (1 + Math.exp(-white / 250));
  els.evalbar.querySelector('i').style.height = (frac * 100).toFixed(1) + '%';
  els.evalbar.title = info.mate !== null ? `Mate in ${Math.abs(info.mate)}` : `${white > 0 ? '+' : ''}${(white / 100).toFixed(2)} (White's view)`;
  const num = $('eval-num');
  num.textContent = info.mate !== null ? `M${Math.abs(info.mate)}` : Math.abs(white / 100).toFixed(1);
  num.className = white >= 0 ? 'w' : 'b';
}
const resetEval = () => { els.evalbar.querySelector('i').style.height = '50%'; $('eval-num').textContent = '0.0'; $('eval-num').className = 'w'; };

// ---------- shapes: arrows and circles drawn with the right mouse button, plus Tesseract's arrows ----------
const COLORS = { g: '#15781b', r: '#b52828', b: '#1f5fd1', y: '#e69500' };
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
  // Tesseract's lines: first moves, best one strongest
  if (ideasVisible() && ideas.lines.length) {
    const v = view();
    if (ideas.start === v.start && ideas.moves.join() === v.moves.join()) {
      const seen = new Set();
      ideas.lines.filter(Boolean).forEach((l, i) => {
        const m = l.pv[0];
        if (!m || seen.has(m)) return;
        seen.add(m);
        out = (i === 0 ? '' : out) + arrowEl(m.slice(0, 2), m.slice(2, 4), '#0070ff', i === 0 ? 0.2 : 0.13, i === 0 ? 0.85 : 0.45) + (i === 0 ? out : '');
      });
    }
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
  if (!before.moves.includes(uci)) return false;
  const capture = !!parseFen(before.fen).board[uci.slice(2, 4)];
  game.moves.push(uci);
  selected = null;
  if (mode === 'play') pendingAnim = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  game.result = outcome(game.start, game.moves);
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
  if (ana.moves[ana.ply] !== uci) ana.moves = ana.moves.slice(0, ana.ply).concat([uci]);
  ana.ply++;
  selected = null;
  pendingAnim = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  sound(capture ? 'capture' : 'move');
  persist();
  render();
  return true;
}

function canMove(pc) {
  if (!pc || !rulesMod) return false;
  if (mode === 'analysis') { const v = view(); return pc[0] === turnAt(v.start, v.moves); }
  return pc[0] === game.user && turnAt(game.start, game.moves) === game.user && !thinking && !game.result;
}

function tryUserMove(from, to) {
  const v = view();
  const legal = rules(v.start, v.moves).moves.filter((m) => m.startsWith(from + to));
  if (!legal.length) return false;
  if (mode === 'play' && (thinking || game.result)) return false;
  const color = turnAt(v.start, v.moves);
  const go = (m) => (mode === 'analysis' ? anaPlay(m) : play(m));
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
  if (userShapes.length) { userShapes = []; renderShapes(); }
  const v = view();
  const pc = parseFen(rules(v.start, v.moves).fen).board[name];
  const mine = canMove(pc);
  if (selected && selected !== name && !mine) {
    if (!tryUserMove(selected, name)) { selected = null; render(); }
    return;
  }
  if (!mine) { selected = null; render(); return; }
  e.preventDefault();
  const wasSelected = selected === name;
  selected = name;
  render();
  const img = squares[name].querySelector('.pc');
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
  d.img.classList.remove('drag');
  d.img.style.transform = '';
  if (mode === 'editor') return editorDrop(d, sqAt(e.clientX, e.clientY));
  if (!d.moved) { if (d.wasSelected) { selected = null; render(); } return; }
  const target = sqAt(e.clientX, e.clientY);
  if (target && target !== d.from) {
    pendingAnim = null;
    if (!tryUserMove(d.from, target)) render();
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
}
function editorFen() {
  let rows = [];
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
  return `${rows.join('/')} ${ed.turn} ${cr} - 0 1`;
}
function editorProblem() {
  const pcs = Object.entries(ed.board);
  const count = (pc) => pcs.filter(([, p]) => p === pc).length;
  if (count('wK') !== 1 || count('bK') !== 1) return 'Each side needs exactly one king.';
  if (pcs.some(([sq, p]) => p[1] === 'P' && (sq[1] === '1' || sq[1] === '8'))) return 'Pawns cannot stand on the first or last rank.';
  if (pcs.length > 32) return 'Too many pieces.';
  const fen = editorFen();
  const r = rules(fen, []);
  if (!r.ok) return 'This position is not legal.';
  const other = fen.replace(` ${ed.turn} `, ` ${ed.turn === 'w' ? 'b' : 'w'} `);
  if (rules(other, []).check) return `${ed.turn === 'w' ? 'Black' : 'White'} is in check, but it is ${ed.turn === 'w' ? "White's" : "Black's"} move.`;
  return null;
}
function renderEditor() {
  drawPieces(ed.board);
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
    // place the chosen piece (a king moves instead of being duplicated)
    if (ed.tool[1] === 'K') for (const [sq, p] of Object.entries(ed.board)) if (p === ed.tool) delete ed.board[sq];
    ed.board[name] = ed.tool;
    return renderEditor();
  }
  if (!pc) return;
  if (ed.tool !== 'move' && pc === ed.tool) {
    // second click on the same piece removes it, unless it gets dragged
  }
  const img = squares[name].querySelector('.pc');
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
  loadEditor([parts[0], parts[1] || 'w', parts[2] || 'KQkq', '-', '0', '1'].join(' '));
  $('fen').blur();
  renderEditor();
});
$('ed-start').onclick = () => { loadEditor(START); renderEditor(); };
$('ed-clear').onclick = () => { ed.board = {}; ed.castling = ''; renderEditor(); };
const editorStart = () => { const f = editorFen(); return f === START ? null : f; };
$('ed-play-w').onclick = () => startFrom(editorStart(), 'w');
$('ed-play-b').onclick = () => startFrom(editorStart(), 'b');
$('ed-analyze').onclick = () => { ana.start = editorStart(); ana.moves = []; ana.ply = 0; setMode('analysis'); };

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
  mode = m;
  document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
  document.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== m));
  $('moves').hidden = m === 'editor';
  $('status').hidden = m === 'editor';
  $('ideas').hidden = !ideasVisible();
  els.evalbar.hidden = !settings.showEval || m === 'editor';
  document.querySelector('.over')?.remove();
  document.querySelector('.promo')?.remove();
  selected = null; drawing = null; shownKey = null;
  resetEval();
  if (m === 'play' && lastInfo && !thinking) updateEval(lastInfo, engineColor());
  if (m === 'play' && game.result) showOver();
  persist();
  render();
}
document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

function analyzeGame() {
  ana.start = game.start; ana.moves = game.moves.slice(); ana.ply = ana.moves.length;
  setMode('analysis');
}
function startFrom(start, user) {
  thinkToken++;
  if (thinking) startWorker();
  thinking = false;
  game.start = start; game.moves = []; game.user = user; game.level = settings.level;
  game.seed = Math.floor(Math.random() * 2e9);
  game.result = rulesMod ? outcome(start, []) : null;
  flipped = user === 'b';
  els.evalbar.classList.toggle('flipped', flipped);
  if (engineReady) send('ucinewgame');
  buildBoard();
  lastInfo = null;
  setMode('play');
  maybeEngineMove();
}

// ---------- controls ----------
function newGame() {
  startFrom(null, settings.side === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : settings.side);
}

function undo() {
  if (thinking || !game.moves.length) return;
  document.querySelector('.over')?.remove();
  game.result = null;
  // take back to the last position where it was your move
  game.moves.pop();
  if (turnAt(game.start, game.moves) !== game.user && game.moves.length) game.moves.pop();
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
  $('strength').querySelectorAll('button').forEach((b) => (b.onclick = () => { if (mode === 'analysis') settings.aStrength = b.dataset.s; else settings.strength = b.dataset.s; persist(); requestIdeas(); renderIdeas(); }));
  const setIdeas = (on) => { settings.ideas = on; $('ideas-toggle').setAttribute('aria-pressed', String(on)); persist(); render(); };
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

const flip = () => { flipped = !flipped; els.evalbar.classList.toggle('flipped', flipped); buildBoard(); render(); };
$('new').onclick = newGame;
$('undo').onclick = undo;
$('flip').onclick = flip;
$('a-flip').onclick = flip;
$('resign').onclick = () => {
  if (game.result || !game.moves.length) return;
  game.result = { winner: engineColor(), why: 'resignation' };
  thinkToken++;
  if (thinking) startWorker();
  thinking = false;
  persist(); render(); showOver();
};
$('to-analysis').onclick = analyzeGame;
const lichessFenUrl = (fen) => 'https://lichess.org/analysis/standard/' + fen.replace(/ /g, '_');
const lichessUrl = () => {
  if (game.start) return lichessFenUrl(fenOf(game.start, game.moves));
  return 'https://lichess.org/analysis/pgn/' + encodeURIComponent(numbered(START, game._sans || []));
};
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
$('copy-pgn').onclick = () => {
  const res = !game.result ? '*' : game.result.winner === 'w' ? '1-0' : game.result.winner === 'b' ? '0-1' : '1/2-1/2';
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const me = 'You', eng = `Tesseract 1.0 (level ${game.level})`;
  const setup = game.start ? `[SetUp "1"]\n[FEN "${game.start}"]\n` : '';
  const pgn = `[Event "Casual game"]\n[Site "tesseract-chess.pages.dev"]\n[Date "${date}"]\n[White "${game.user === 'w' ? me : eng}"]\n[Black "${game.user === 'b' ? me : eng}"]\n[Result "${res}"]\n${setup}\n${numbered(game.start || START, game._sans || [])} ${res}\n`;
  copyText($('copy-pgn'), pgn, 'Copy PGN');
};
const nav = (ply) => { ana.ply = Math.max(0, Math.min(ana.moves.length, ply)); selected = null; persist(); render(); };
$('nav-first').onclick = () => nav(0);
$('nav-prev').onclick = () => nav(ana.ply - 1);
$('nav-next').onclick = () => nav(ana.ply + 1);
$('nav-last').onclick = () => nav(ana.moves.length);
document.addEventListener('keydown', (e) => {
  if (mode !== 'analysis' || e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') { nav(ana.ply - 1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { nav(ana.ply + 1); e.preventDefault(); }
  else if (e.key === 'Home') { nav(0); e.preventDefault(); }
  else if (e.key === 'End') { nav(ana.moves.length); e.preventDefault(); }
});
const syncEvalToggles = () => document.querySelectorAll('.eval-toggle').forEach((b) => b.setAttribute('aria-pressed', String(settings.showEval)));
document.querySelectorAll('.eval-toggle').forEach((b) => (b.onclick = () => {
  settings.showEval = !settings.showEval;
  els.evalbar.hidden = !settings.showEval || mode === 'editor';
  syncEvalToggles(); persist();
}));
syncEvalToggles();
els.coords.checked = settings.coords;
els.coords.onchange = () => { settings.coords = els.coords.checked; buildBoard(); render(); persist(); };
els.sound.checked = settings.sound;
els.sound.onchange = () => { settings.sound = els.sound.checked; persist(); };
$('copy-build').onclick = () => copyText($('copy-build'), $('build-cmd').textContent, 'Copy');

// ---------- start ----------
applyTheme();
buildLevels();
buildSide();
buildStyle();
buildPalette();
buildIdeasControls();
flipped = game.user === 'b';
els.evalbar.classList.toggle('flipped', flipped);
buildBoard();
setMode(mode);

TesseractEngine({ locateFile: (p) => '/engine/' + p, print: () => {}, printErr: () => {} }).then((m) => {
  rulesMod = m;
  m.ccall('web_init', 'number', ['number'], [1]);
  // saved games with an illegal move list (e.g. from an older version) are dropped
  if (!rules(game.start, game.moves).ok) { game.start = null; game.moves = []; game.result = null; }
  if (!rules(ana.start, ana.moves).ok) { ana.start = null; ana.moves = []; ana.ply = 0; }
  ana.ply = Math.min(ana.ply, ana.moves.length);
  render();
  if (game.result) showOver();
  maybeEngineMove();
}).catch(() => setStatus('This browser cannot run WebAssembly, so the engine cannot load.', ''));
startWorker();
startIdeasWorker();
setInterval(levelLabel, 1000);
