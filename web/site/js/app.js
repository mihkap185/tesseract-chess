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
  movelist: $('movelist'), movesEmpty: $('moves-empty'), moves: $('moves'), evalbar: $('evalbar'), showEval: $('show-eval'),
  themes: $('themes'), sets: $('sets'), coords: $('coords'), sound: $('sound'),
};

// ---------- settings + saved game ----------
const SAVE_KEY = 'tesseract.v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { return {}; } })();
const settings = {
  level: saved.level ?? 4, side: saved.side ?? 'w', theme: saved.theme ?? 'slate', set: saved.set ?? 'cburnett',
  coords: saved.coords ?? true, sound: saved.sound ?? true, showEval: saved.showEval ?? false,
};
const game = { moves: [], user: 'w', level: settings.level, result: null, seed: Math.floor(Math.random() * 2e9) };
if (saved.game && Array.isArray(saved.game.moves)) Object.assign(game, saved.game);
let flipped = false;
const persist = () => {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify({ ...settings, game })); } catch { /* private mode */ }
};

// ---------- rules (a second engine instance on the main thread, used only for move generation) ----------
let rulesMod = null;
const rulesCache = new Map();
function rules(moves) {
  const key = moves.join(' ');
  if (rulesCache.has(key)) return rulesCache.get(key);
  const r = JSON.parse(rulesMod.ccall('web_rules', 'string', ['string'], ['startpos moves ' + key]));
  rulesCache.set(key, r);
  return r;
}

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
  return { board, turn, castling, ep, half: +half, full: +full };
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

function outcome(moves) {
  const r = rules(moves);
  const turn = r.fen.split(' ')[1];
  if (!r.moves.length) return r.check ? { winner: turn === 'w' ? 'b' : 'w', why: 'checkmate' } : { winner: null, why: 'stalemate' };
  if (r.insufficient) return { winner: null, why: 'insufficient material' };
  if (+r.fen.split(' ')[4] >= 100) return { winner: null, why: 'the fifty-move rule' };
  const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
  const k = key(r.fen);
  let count = 0;
  for (let i = moves.length; i >= 0; i -= 2) if (key(rules(moves.slice(0, i)).fen) === k) count++;
  if (count >= 3) return { winner: null, why: 'threefold repetition' };
  return null;
}

// ---------- engine worker ----------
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
function onEngineLine(line) {
  if (line.startsWith('info depth')) {
    const d = line.match(/ depth (\d+)/), cp = line.match(/ score cp (-?\d+)/), mate = line.match(/ score mate (-?\d+)/);
    lastInfo = { depth: d ? +d[1] : 0, cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null };
    if (thinking) setStatus(`Tesseract is thinking · depth ${lastInfo.depth}`, 'thinking');
  } else if (line.startsWith('bestmove')) {
    const best = line.split(' ')[1];
    const token = thinkToken;
    const wait = Math.max(0, 450 - (performance.now() - thinkStart)); // never answer instantly
    setTimeout(() => {
      if (token !== thinkToken || !thinking) return;
      thinking = false;
      if (lastInfo) updateEval(lastInfo, engineColor());
      if (best && best !== '0000') play(best, true);
    }, wait);
  }
}

const turnOf = (moves) => (moves.length % 2 === 0 ? 'w' : 'b');
const engineColor = () => (game.user === 'w' ? 'b' : 'w');

function maybeEngineMove() {
  if (!engineReady || thinking || game.result || !rulesMod) return;
  if (turnOf(game.moves) !== engineColor()) return;
  thinking = true; thinkStart = performance.now(); thinkToken++; lastInfo = null;
  const lv = LEVELS[game.level - 1];
  send(`setoption name WebLevel value ${game.level}`);
  send(`setoption name NoiseSeed value ${game.seed}`);
  send('position startpos' + (game.moves.length ? ' moves ' + game.moves.join(' ') : ''));
  send(`go movetime ${lv.ms}`);
  setStatus('Tesseract is thinking', 'thinking');
  render();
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
let selected = null, pendingAnim = null;

function render() {
  const r = rulesMod ? rules(game.moves) : { fen: START, moves: [], check: false };
  const pos = parseFen(r.fen);
  const last = game.moves[game.moves.length - 1];
  for (const [name, el] of Object.entries(squares)) {
    el.classList.toggle('last', !!last && (last.slice(0, 2) === name || last.slice(2, 4) === name));
    el.classList.toggle('sel', selected === name);
    const pc = pos.board[name];
    el.classList.toggle('check', r.check && pc === pos.turn + 'K');
    el.querySelectorAll('.pc, .dot').forEach((n) => n.remove());
    if (pc) {
      const img = document.createElement('img');
      img.className = 'pc'; img.src = pieceSrc(pc); img.alt = ''; img.draggable = false;
      img.dataset.pc = pc;
      el.appendChild(img);
    }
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
  els.board.classList.toggle('busy', thinking || !!game.result);
  renderMoves();
  renderStatus();
  $('undo').disabled = thinking || game.moves.length < 1 || !rulesMod;
}

function renderMoves() {
  if (!rulesMod) return;
  const sans = [];
  for (let i = 0; i < game.moves.length; i++) sans.push(toSan(rules(game.moves.slice(0, i)), game.moves[i], rules(game.moves.slice(0, i + 1))));
  els.movelist.innerHTML = '';
  for (let i = 0; i < sans.length; i += 2) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${sans[i]}</span><span>${sans[i + 1] || ''}</span>`;
    els.movelist.appendChild(li);
  }
  const spans = els.movelist.querySelectorAll('span');
  if (spans.length && sans.length) spans[sans.length - 1].classList.add('cur');
  els.movesEmpty.hidden = sans.length > 0;
  els.moves.scrollTop = els.moves.scrollHeight;
  game._sans = sans;
}

function setStatus(text, kind) {
  els.statusText.textContent = text;
  els.status.className = 'status' + (kind ? ' ' + kind : '');
}

function renderStatus() {
  if (!rulesMod) return setStatus('Loading engine…', '');
  if (game.result) {
    const { winner, why } = game.result;
    const msg = winner === null ? `Draw by ${why}.` : winner === game.user ? `You win by ${why}.` : `Tesseract wins by ${why}.`;
    return setStatus(msg, '');
  }
  if (thinking) return setStatus(lastInfo ? `Tesseract is thinking · depth ${lastInfo.depth}` : 'Tesseract is thinking', 'thinking');
  if (!engineReady) return setStatus('Loading engine…', '');
  setStatus(turnOf(game.moves) === game.user ? 'Your move' : 'Waiting', 'you');
}

function showOver() {
  document.querySelector('.over')?.remove();
  if (!game.result) return;
  const { winner, why } = game.result;
  const head = winner === null ? 'Draw.' : winner === game.user ? 'You win.' : 'Tesseract wins.';
  const box = document.createElement('div');
  box.className = 'over';
  box.innerHTML = `<div><strong>${head}</strong><span>By ${why}, level ${game.level}.</span></div><div class="over-actions"><a class="pill pill-outline pill-sm" target="_blank" rel="noopener">Analyze on Lichess</a><button type="button" class="pill pill-light pill-sm">Play again</button></div>`;
  box.querySelector('a').href = lichessUrl();
  box.querySelector('button').onclick = newGame;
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
}

// ---------- making moves ----------
function play(uci, byEngine = false) {
  const before = rules(game.moves);
  if (!before.moves.includes(uci)) return false;
  const pos = parseFen(before.fen);
  const capture = !!pos.board[uci.slice(2, 4)];
  game.moves.push(uci);
  selected = null;
  pendingAnim = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  game.result = outcome(game.moves);
  sound(capture ? 'capture' : 'move');
  persist();
  render();
  if (game.result) { showOver(); sound('end'); }
  else maybeEngineMove();
  return true;
}

function tryUserMove(from, to) {
  if (thinking || game.result || turnOf(game.moves) !== game.user) return false;
  const legal = rules(game.moves).moves.filter((m) => m.startsWith(from + to));
  if (!legal.length) return false;
  if (legal.length > 1 || legal[0].length === 5) { askPromotion(from, to); return true; }
  return play(legal[0]);
}

function askPromotion(from, to) {
  const box = document.createElement('div');
  box.className = 'promo';
  const row = document.createElement('div');
  for (const p of ['q', 'r', 'b', 'n']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[p]);
    b.innerHTML = `<img src="${pieceSrc(game.user + p.toUpperCase())}" alt="">`;
    b.onclick = () => { box.remove(); play(from + to + p); };
    row.appendChild(b);
  }
  box.appendChild(row);
  box.onclick = (e) => { if (e.target === box) { box.remove(); selected = null; render(); } };
  els.board.parentElement.appendChild(box);
}

// pointer input: click-click and drag
let drag = null;
els.board.addEventListener('pointerdown', (e) => {
  const sqEl = e.target.closest('.sq');
  if (!sqEl || !rulesMod) return;
  const name = sqEl.dataset.sq;
  const pos = parseFen(rules(game.moves).fen);
  const pc = pos.board[name];
  const mine = pc && pc[0] === game.user && turnOf(game.moves) === game.user && !thinking && !game.result;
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
  const rect = squares[name].getBoundingClientRect();
  drag = { from: name, img, rect, x: e.clientX, y: e.clientY, moved: false, wasSelected };
  els.board.setPointerCapture(e.pointerId);
});
els.board.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  drag.img.classList.add('drag');
  drag.img.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
});
els.board.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const d = drag; drag = null;
  d.img.classList.remove('drag');
  d.img.style.transform = '';
  if (!d.moved) { if (d.wasSelected) { selected = null; render(); } return; }
  const target = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n.classList?.contains('sq'));
  if (target && target.dataset.sq !== d.from) {
    pendingAnim = null;
    if (!tryUserMove(d.from, target.dataset.sq)) render();
  } else render();
});
els.board.addEventListener('pointercancel', () => { if (drag) { drag.img.classList.remove('drag'); drag.img.style.transform = ''; drag = null; render(); } });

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

// ---------- controls ----------
function newGame() {
  thinkToken++;
  if (thinking) startWorker(); // a search can't be interrupted inside the worker, so restart it
  thinking = false;
  document.querySelector('.over')?.remove();
  document.querySelector('.promo')?.remove();
  game.moves = [];
  game.result = null;
  game.level = settings.level;
  game.user = settings.side === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : settings.side;
  game.seed = Math.floor(Math.random() * 2e9);
  selected = null;
  flipped = game.user === 'b';
  els.evalbar.classList.toggle('flipped', flipped);
  els.evalbar.querySelector('i').style.height = '50%';
  if (engineReady) send('ucinewgame');
  buildBoard();
  persist();
  render();
  maybeEngineMove();
}

function undo() {
  if (thinking || !game.moves.length) return;
  document.querySelector('.over')?.remove();
  game.result = null;
  // take back to the last position where it was your move
  game.moves.pop();
  if (turnOf(game.moves) !== game.user && game.moves.length) game.moves.pop();
  selected = null;
  persist();
  render();
  maybeEngineMove();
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
      buildLevels();
      if (!game.moves.length || game.result) { game.level = lv.n; }
      persist();
    };
    els.levels.appendChild(b);
  }
  const lv = LEVELS[settings.level - 1];
  els.lvlOut.textContent = `Level ${lv.n}` + (lv.elo ? ` · about ${lv.elo}` : '') + (game.moves.length && !game.result && game.level !== settings.level ? ' (next game)' : '');
}

function buildSide() {
  els.side.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.side === settings.side));
    b.onclick = () => { settings.side = b.dataset.side; buildSide(); persist(); };
  });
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
    b.onclick = () => { settings.set = s.id; buildStyle(); persist(); render(); };
    els.sets.appendChild(b);
  }
}

$('new').onclick = newGame;
$('undo').onclick = undo;
$('flip').onclick = () => { flipped = !flipped; els.evalbar.classList.toggle('flipped', flipped); buildBoard(); render(); };
$('resign').onclick = () => {
  if (game.result || !game.moves.length) return;
  game.result = { winner: engineColor(), why: 'resignation' };
  thinkToken++;
  if (thinking) startWorker();
  thinking = false;
  persist(); render(); showOver();
};
const movetext = () => (game._sans || []).map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ` : '') + s).join(' ');
const lichessUrl = () => 'https://lichess.org/analysis/pgn/' + encodeURIComponent(movetext());
$('analyze').onclick = () => { if (game.moves.length) window.open(lichessUrl(), '_blank', 'noopener'); };
$('copy-pgn').onclick = async () => {
  const res = !game.result ? '*' : game.result.winner === 'w' ? '1-0' : game.result.winner === 'b' ? '0-1' : '1/2-1/2';
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const me = 'You', eng = `Tesseract 1.0 (level ${game.level})`;
  let body = '';
  (game._sans || []).forEach((s, i) => { body += (i % 2 === 0 ? `${i / 2 + 1}. ` : '') + s + ' '; });
  const pgn = `[Event "Casual game"]\n[Site "tesseract-chess.pages.dev"]\n[Date "${date}"]\n[White "${game.user === 'w' ? me : eng}"]\n[Black "${game.user === 'b' ? me : eng}"]\n[Result "${res}"]\n\n${body}${res}\n`;
  try { await navigator.clipboard.writeText(pgn); $('copy-pgn').textContent = 'Copied'; } catch { $('copy-pgn').textContent = 'Copy failed'; }
  setTimeout(() => ($('copy-pgn').textContent = 'Copy PGN'), 1500);
};
els.showEval.checked = settings.showEval;
els.evalbar.hidden = !settings.showEval;
els.showEval.onchange = () => { settings.showEval = els.showEval.checked; els.evalbar.hidden = !settings.showEval; persist(); };
els.coords.checked = settings.coords;
els.coords.onchange = () => { settings.coords = els.coords.checked; buildBoard(); render(); persist(); };
els.sound.checked = settings.sound;
els.sound.onchange = () => { settings.sound = els.sound.checked; persist(); };
$('copy-build').onclick = async () => {
  try { await navigator.clipboard.writeText($('build-cmd').textContent); $('copy-build').textContent = 'Copied'; } catch { /* ignore */ }
  setTimeout(() => ($('copy-build').textContent = 'Copy'), 1500);
};

// ---------- start ----------
applyTheme();
buildLevels();
buildSide();
buildStyle();
flipped = game.user === 'b';
els.evalbar.classList.toggle('flipped', flipped);
buildBoard();
render();

TesseractEngine({ locateFile: (p) => '/engine/' + p, print: () => {}, printErr: () => {} }).then((m) => {
  rulesMod = m;
  m.ccall('web_init', 'number', ['number'], [1]);
  // a saved game with an illegal move list (e.g. from an older version) is dropped
  if (!rules(game.moves).ok) { game.moves = []; game.result = null; }
  render();
  if (game.result) showOver();
  maybeEngineMove();
}).catch(() => setStatus('This browser cannot run WebAssembly, so the engine cannot load.', ''));
startWorker();

// level label refresh after a game changes
setInterval(() => buildLevelsLabel(), 1000);
function buildLevelsLabel() {
  const lv = LEVELS[settings.level - 1];
  els.lvlOut.textContent = `Level ${lv.n}` + (lv.elo ? ` · about ${lv.elo}` : '') + (game.moves.length && !game.result && game.level !== settings.level ? ' · next game' : '');
}
