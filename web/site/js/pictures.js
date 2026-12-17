// Pictures printed as boards of small squares (same technique as mihirkapoor.pages.dev).
import { printBoardEdge, ACCENT } from './objects.js';
import { fit, matrix } from './tone.js';

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- the Tesseract mark, large, in the black band (one square in the accent) ----
const KNIGHT = [
  '.....X......', '.....XX.....', '....XXXX....', '...XXXXXX...', '..XX.XXXXX..', '.XXXXXXXXXX.',
  'XXXXXXXXXXX.', 'XXX..XXXXXX.', '.....XXXXXX.', '....XXXXXX..', '...XXXXXXXX.', '..XXXXXXXXXX',
];
const big = document.getElementById('mark-big');
if (big) {
  let s = '';
  KNIGHT.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === 'X') s += `<rect x="${x * 10 + 0.8}" y="${y * 10 + 0.8}" width="8.4" height="8.4" fill="${x === 5 && y === 0 ? ACCENT : 'currentColor'}"/>`;
  }));
  big.innerHTML = s;
}

// ---- Elo chart: each tested step since the hand-written evaluation, stacked as columns of squares ----
const STEPS = [
  ['HCE', 0], ['net 1', 18.5], ['net 2', 139], ['net 3', 88.7], ['net 4', 70.4], ['tune', 27.4], ['corr', 17],
  ['net 5', 44.4], ['net 6', 32.8], ['net 7', 22.6], ['tune', 54.3],
];
function printChart(canvas) {
  const H = canvas.clientHeight || 240;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const cell = 6, w = Math.floor(W / cell), h = Math.floor(H / cell);
  const total = STEPS.reduce((a, [, v]) => a + v, 0);
  const cols = STEPS.length, colW = Math.floor((w - 8) / cols), top = 5, bottom = h - 3;
  const a = new Float32Array(w * h).fill(1);
  const acc = new Int8Array(w * h);
  let sum = 0;
  STEPS.forEach(([, v], i) => {
    sum += v;
    const hgt = Math.max(1, Math.round((sum / total) * (bottom - top)));
    const x0 = 4 + i * colW;
    for (let x = x0; x < x0 + colW - 1; x++)
      for (let y = bottom - hgt; y < bottom; y++) {
        a[y * w + x] = 0.08;
        if (i === cols - 1) acc[y * w + x] = 1;
      }
  });
  // baseline
  for (let x = 4; x < 4 + cols * colW - 1; x++) a[bottom * w + x] = 0.5;
  matrix(g, a, w, h, cell, '#e6e9ee', (x, y) => (acc[y * w + x] ? ACCENT : '#e6e9ee'));
}


// ---- the network: an 8x8 board of inputs -> a column of hidden units -> one output (in the accent) ----
function rng(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }
function printNet(canvas) {
  const H = canvas.clientHeight || 240;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const cell = 6, w = Math.floor(W / cell), h = Math.floor(H / cell);
  const a = new Float32Array(w * h).fill(1), acc = new Int8Array(w * h);
  const put = (x, y, v, ac = 0) => { if (x >= 0 && y >= 0 && x < w && y < h) { a[y * w + x] = Math.min(a[y * w + x], v); if (ac) acc[y * w + x] = 1; } };
  const r = rng(7);
  // input: a board, 2x2 squares per board square; occupied squares bright (a middlegame)
  const board = ['r...kb.r', 'pp.n.ppp', '..p.pn..', 'q..p....', '...P.B..', '..N.PN..', 'PPQ..PPP', '..KR...R'];
  const bx = Math.max(2, Math.round(w * 0.12)), by = Math.round((h - 16) / 2);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const occ = board[y][x] !== '.', dark = (x + y) % 2 === 1;
    const v = occ ? 0.05 : dark ? 0.78 : 0.9;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) put(bx + x * 2 + i, by + y * 2 + j, v);
  }
  // hidden layer: two tall columns of units with varied activation
  const hx = Math.round(w * 0.55), top = 3, bot = h - 4;
  for (let y = top; y < bot; y++) for (let c = 0; c < 2; c++) put(hx + c * 2, y, 0.15 + 0.8 * r() ** 1.6);
  // connections: sparse dotted lines from the board to the hidden units
  for (let k = 0; k < 14; k++) {
    const sx = bx + 16, sy = by + Math.floor(r() * 16), ty = top + Math.floor(r() * (bot - top));
    const n = hx - sx - 1;
    for (let i = 1; i < n; i += 2) put(sx + i, Math.round(sy + (ty - sy) * (i / n)), 0.72);
  }
  // output unit and its lines
  const ox = Math.min(w - 4, hx + Math.round(w * 0.24)), oy = Math.round(h / 2) - 1;
  for (let y = top; y < bot; y += 3) { const n = ox - hx - 3; for (let i = 1; i < n; i += 2) put(hx + 3 + i, Math.round(y + (oy - y) * (i / n)), 0.78); }
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) put(ox + i, oy + j, 0.02, 1);
  matrix(g, a, w, h, cell, '#e6e9ee', (x, y) => (acc[y * w + x] ? ACCENT : '#e6e9ee'));
}

// ---- the search: a tree, most branches cut off early, the principal line in the accent ----
function printTree(canvas) {
  const H = canvas.clientHeight || 240;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const cell = 6, w = Math.floor(W / cell), h = Math.floor(H / cell);
  const a = new Float32Array(w * h).fill(1), acc = new Int8Array(w * h);
  const put = (x, y, v, ac = 0) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) { a[y * w + x] = Math.min(a[y * w + x], v); if (ac) acc[y * w + x] = 1; } };
  const r = rng(11);
  const levels = 6, top = 3, dy = Math.floor((h - 7) / levels);
  function node(x, y, depth, span, pv, alive) {
    put(x, y, alive ? 0.02 : 0.6, pv);
    if (depth === levels || !alive) return;
    const kids = depth === 0 ? 5 : 3 + Math.floor(r() * 2);
    for (let k = 0; k < kids; k++) {
      const cx = x - span / 2 + (span * (k + 0.5)) / kids, cy = y + dy;
      const kidPv = pv && k === Math.floor(kids / 2);
      const kidAlive = kidPv || (k < 2 && r() < 0.55) || depth < 1;
      const steps = Math.max(Math.abs(cx - x), dy);
      for (let i = 1; i < steps; i++) put(x + (cx - x) * (i / steps), y + (cy - y) * (i / steps), kidAlive ? 0.35 : 0.8, kidPv);
      node(cx, cy, depth + 1, span / kids * 1.05, kidPv, kidAlive);
    }
  }
  node(w / 2, top, 0, w * 0.92, true, true);
  matrix(g, a, w, h, cell, '#e6e9ee', (x, y) => (acc[y * w + x] ? ACCENT : '#e6e9ee'));
}

// ---- Mihir bot: a wall of small boards (positions from his games), one picked out in the accent ----
function printPositions(canvas) {
  const H = canvas.clientHeight || 240;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const cell = 6, w = Math.floor(W / cell), h = Math.floor(H / cell);
  const a = new Float32Array(w * h).fill(1), acc = new Int8Array(w * h);
  const m = 6, step = m + 2;
  const nx = Math.floor((w - 2) / step), ny = Math.floor((h - 2) / step);
  const ox = Math.floor((w - nx * step + 2) / 2), oy = Math.floor((h - ny * step + 2) / 2);
  const r = rng(23);
  const pick = [Math.floor(nx / 2), Math.floor(ny / 2)];
  for (let by = 0; by < ny; by++) for (let bx = 0; bx < nx; bx++) {
    const hot = bx === pick[0] && by === pick[1];
    const d = Math.hypot((bx - (nx - 1) / 2) / (nx / 2), (by - (ny - 1) / 2) / (ny / 2));
    const fade = hot ? 1 : Math.max(0.18, 1 - d * 0.75);
    for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) {
      const piece = r() < 0.3;
      const v = piece ? 0.08 : (x + y) % 2 ? 0.72 : 0.86;
      const i = (oy + by * step + y) * w + ox + bx * step + x;
      a[i] = 1 - (1 - v) * fade;
      if (hot && piece) acc[i] = 1;
    }
  }
  matrix(g, a, w, h, cell, '#e6e9ee', (x, y) => (acc[y * w + x] ? ACCENT : '#e6e9ee'));
}

// ---- Mihir bot: 100 of his moves, the 54 it guessed exactly in the accent ----
function printGuesses(canvas) {
  const H = canvas.clientHeight || 240;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const cell = 6, w = Math.floor(W / cell), h = Math.floor(H / cell);
  const a = new Float32Array(w * h).fill(1), acc = new Int8Array(w * h);
  const b = 2, step = b + 1, n = 10;
  const ox = Math.floor((w - n * step + 1) / 2), oy = Math.floor((h - n * step + 1) / 2);
  for (let k = 0; k < n * n; k++) {
    const col = k % n, row = n - 1 - Math.floor(k / n); // fill from the bottom row up
    const hit = k < 54;
    for (let y = 0; y < b; y++) for (let x = 0; x < b; x++) {
      const i = (oy + row * step + y) * w + ox + col * step + x;
      a[i] = hit ? 0.02 : 0.74;
      if (hit) acc[i] = 1;
    }
  }
  matrix(g, a, w, h, cell, '#e6e9ee', (x, y) => (acc[y * w + x] ? ACCENT : '#e6e9ee'));
}

// ---- draw the tiles lazily, one per frame, each isolated ----
const jobs = [
  ['pic-knight', (c) => printNet(c)],
  ['pic-chart', (c) => printChart(c)],
  ['pic-speed', (c) => printTree(c)],
  ['pic-positions', (c) => printPositions(c)],
  ['pic-guesses', (c) => printGuesses(c)],
];
function drawAll() {
  jobs.forEach(([id, draw], i) => {
    const c = document.getElementById(id);
    if (!c) return;
    setTimeout(() => { try { draw(c); } catch { /* decorative */ } }, 60 * i);
  });
}
if ('IntersectionObserver' in window) {
  const first = document.getElementById('pic-knight');
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); drawAll(); } }, { rootMargin: '400px' });
  if (first) io.observe(first);
} else drawAll();

// ---- chessboard edge strips with a faint drifting highlight ----
const edges = [...document.querySelectorAll('canvas.board-edge')];
const onScreen = new Set();
const drawEdges = (time = 0) => edges.forEach((c, i) => {
  if (time && !onScreen.has(c)) return;
  const t = still ? null : ((time / 14000 + i * 0.37) % 1.4) - 0.2;
  try { printBoardEdge(c, { cell: 6, square: 6, dir: c.dataset.dir || 'down', t }); } catch { /* decorative */ }
});
drawEdges();
if (!still && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach((e) => (e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target))));
  edges.forEach((c) => io.observe(c));
  let last = 0;
  const tick = (now) => {
    if (now - last > 125 && !document.hidden && onScreen.size) { last = now; drawEdges(now); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
let edgeW = innerWidth, picT = 0;
addEventListener('resize', () => {
  if (innerWidth === edgeW) return; // phones fire resize when the address bar moves
  edgeW = innerWidth;
  drawEdges();
  clearTimeout(picT);
  picT = setTimeout(drawAll, 250);
});

// ---- scroll reveal ----
const targets = document.querySelectorAll('main .tile, main .h-section, main .lede-c, main .dl a, main .build, .band blockquote');
const seen = new Map();
targets.forEach((el) => {
  el.classList.add('rv');
  const p = el.parentElement, i = seen.get(p) ?? 0;
  seen.set(p, i + 1);
  el.style.setProperty('--rv-delay', `${Math.min(i, 5) * 90}ms`);
});
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
  targets.forEach((el) => io.observe(el));
} else targets.forEach((el) => el.classList.add('in'));
