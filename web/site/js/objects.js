// Small objects printed as boards of squares (matrix screen), used for every small picture on the site.
// Each object is a distance function (y up, floor at y = 0) plus a part() that marks the accent parts.
import { box, cyl, sphere, turn, fit, flip, matrix, cameraParts, tonesParts, tones, paint } from './tone.js';

const ACCENT = '#0070ff'; // Team 254 blue
const ACCENT_2 = '#7aa6d6'; // Bellarmine blue (light)

// ---------- An FRC swerve-drive robot: frame, blue bumpers, four swerve modules, an elevator ----------
function robot(x, y, z) {
  const frame = box(x, y - 0.42, z, 0.86, 0.07, 0.86);
  const bumpers = bumper(x, y, z);
  const ax = Math.abs(x) - 0.62, az = Math.abs(z) - 0.62;
  const module = cyl(ax, y - 0.62, az, 0.17, 0.14); // module motors on top of the frame
  const wheel = cyl(ax, az, y - 0.2, 0.2, 0.07); // wheel under each corner (axle along z)
  const mastX = Math.abs(x) - 0.32;
  const mast = box(mastX, y - 1.25, z + 0.35, 0.05, 0.78, 0.05);
  const carriage = box(x, y - 1.55, z + 0.28, 0.4, 0.12, 0.08);
  const battery = box(x + 0.25, y - 0.62, z - 0.35, 0.18, 0.13, 0.11);
  return Math.min(frame, bumpers, module, wheel, mast, carriage, battery);
}
function bumper(x, y, z) {
  return Math.min(
    box(x, y - 0.3, Math.abs(z) - 0.98, 1.08, 0.13, 0.11),
    box(Math.abs(x) - 0.98, y - 0.3, z, 0.11, 0.13, 1.08),
  );
}
const robotPart = (x, y, z) => (bumper(x, y, z) < 0.02 ? 1 : 0);

// ---------- A self-driving test car (CARLA): body, cabin, wheels, a lidar puck on the roof ----------
function car(x, y, z) {
  const body = box(x, y - 0.5, z, 1.25, 0.2, 0.56);
  const cabin = box(x + 0.12, y - 0.86, z, 0.66, 0.18, 0.5);
  const wheel = cyl(Math.abs(x) - 0.78, Math.abs(z) - 0.56, y - 0.3, 0.3, 0.1);
  const lidar = cyl(x + 0.12, y - 1.12, z, 0.17, 0.09);
  const mount = cyl(x + 0.12, y - 1.05, z, 0.07, 0.05);
  return Math.min(body, cabin, wheel, lidar, mount);
}
const carPart = (x, y, z) => (cyl(x + 0.12, y - 1.12, z, 0.17, 0.09) < 0.02 ? 1 : 0);

// ---------- A laptop, lid open, the screen lit ----------
function laptop(x, y, z) {
  const base = box(x, y - 0.05, z, 0.95, 0.05, 0.62);
  const [ry, rz] = turn(y - 0.1, z + 0.6, 0.28); // hinge at the back edge, lid tilted back
  const lid = box(x, ry - 0.62, rz, 0.95, 0.62, 0.035);
  const keys = box(x, y - 0.11, z + 0.08, 0.78, 0.015, 0.3);
  return Math.min(base, lid, keys);
}
const laptopPart = (x, y, z) => {
  const [ry, rz] = turn(y - 0.1, z + 0.6, 0.28);
  return rz > 0.02 && Math.abs(x) < 0.85 && ry > 0.12 && ry < 1.15 ? 1 : 0;
};

// ---------- A chess knight ----------
function knight(x, y, z) {
  const base = Math.min(cyl(x, y - 0.1, z, 0.52, 0.1), cyl(x, y - 0.27, z, 0.42, 0.07));
  const [nx, ny] = turn(x - 0.04, y - 0.74, -0.18);
  const neck = box(nx, ny, z, 0.3, 0.44, 0.23);
  const [hx, hy] = turn(x - 0.22, y - 1.3, -0.55);
  const head = box(hx, hy, z, 0.4, 0.19, 0.2);
  const muzzle = box(x - 0.5, y - 1.07, z, 0.12, 0.1, 0.16);
  const ear = box(x, y - 1.6, Math.abs(z) - 0.1, 0.06, 0.13, 0.04);
  const mane = box(x + 0.26, y - 1.0, z, 0.08, 0.46, 0.12);
  return Math.min(base, neck, head, muzzle, ear, mane) - 0.04;
}
const knightPart = (x, y, z) => (y < 0.36 ? 1 : 0); // the base ring


// ---------- More chess pieces for the page background ----------
const pieceBase = (x, y, z) => Math.min(cyl(x, y - 0.1, z, 0.48, 0.1), cyl(x, y - 0.25, z, 0.38, 0.06));
function rook(x, y, z) {
  const body = cyl(x, y - 0.8, z, 0.3, 0.6);
  let top = cyl(x, y - 1.46, z, 0.4, 0.14);
  const ax = Math.abs(x), az = Math.abs(z);
  top = Math.max(top, -box(ax, y - 1.58, z, 0.08, 0.1, 0.6), -box(x, y - 1.58, az, 0.6, 0.1, 0.08));
  return Math.min(pieceBase(x, y, z), body, top);
}
function bishop(x, y, z) {
  const body = cyl(x, y - 0.75, z, 0.24, 0.5);
  const collar = cyl(x, y - 1.25, z, 0.32, 0.045);
  const head = Math.hypot(x, (y - 1.58) * 0.72, z) - 0.27;
  const [sx, sy] = turn(x - 0.08, y - 1.68, -0.7);
  const slit = box(sx, sy, z, 0.03, 0.2, 0.4);
  const tip = sphere(x, y - 1.98, z, 0.08);
  return Math.min(pieceBase(x, y, z), body, collar, Math.max(head, -slit), tip);
}
function queen(x, y, z) {
  const body = cyl(x, y - 0.85, z, 0.28, 0.62);
  const collar = cyl(x, y - 1.5, z, 0.37, 0.05);
  const crown = cyl(x, y - 1.66, z, 0.31, 0.12);
  const a = Math.atan2(z, x), k = Math.PI / 4, aa = a - k * Math.round(a / k), rr = Math.hypot(x, z);
  const spikes = sphere(rr * Math.cos(aa) - 0.3, y - 1.82, rr * Math.sin(aa), 0.07);
  const ball = sphere(x, y - 1.92, z, 0.11);
  return Math.min(pieceBase(x, y, z), body, collar, crown, spikes, ball);
}
function king(x, y, z) {
  const body = cyl(x, y - 0.88, z, 0.3, 0.66);
  const collar = cyl(x, y - 1.56, z, 0.38, 0.05);
  const head = cyl(x, y - 1.74, z, 0.27, 0.14);
  const cross = Math.min(box(x, y - 2.12, z, 0.055, 0.2, 0.055), box(x, y - 2.14, z, 0.16, 0.055, 0.055));
  return Math.min(pieceBase(x, y, z), body, collar, head, cross);
}
const noPart = () => 0;
const kingPart = (x, y, z) => (y > 1.9 ? 1 : 0); // the cross in 254 blue
const pieceView = { eye: [1.6, 1.9, 5.2], at: [0, 1.1, 0], zoom: 3.3, light: [-0.6, 1, 0.7], pool: 4 };

const SUBJECTS = {
  robot: { scene: robot, part: robotPart, view: { eye: [3.4, 3.0, 4.6], at: [0, 0.75, 0], zoom: 3.0, light: [-0.5, 1, 0.6], pool: 7 } },
  car: { scene: car, part: carPart, view: { eye: [2.2, 1.9, 5.2], at: [0, 0.6, 0], zoom: 3.6, light: [-0.4, 1, 0.7], pool: 7 } },
  laptop: { scene: laptop, part: laptopPart, view: { eye: [2.4, 2.4, 3.6], at: [0, 0.3, -0.2], zoom: 2.4, light: [-0.5, 1, 0.9], pool: 6 } },
  knight: { scene: knight, part: knightPart, view: { eye: [-1.4, 1.6, 4.4], at: [0.05, 0.7, 0], zoom: 2.4, light: [-0.6, 1, 0.7], pool: 4 } },
  rook: { scene: rook, part: noPart, view: pieceView },
  bishop: { scene: bishop, part: noPart, view: pieceView },
  queen: { scene: queen, part: noPart, view: pieceView },
  king: { scene: king, part: kingPart, view: pieceView },
};

// Print a subject into a canvas on a dark tile: light squares, accent parts in 254 blue.
export function printObject(canvas, name, { cell = 5, ink = '#e6e9ee', accent = ACCENT, height, angle = 0 } = {}) {
  const base = SUBJECTS[name];
  // optionally turn the subject about its upright axis by `angle` radians
  const rot = (f) => (x, y, z) => { const [rx, rz] = turn(x, z, angle); return f(rx, y, rz); };
  const s = angle ? { ...base, scene: rot(base.scene), part: rot(base.part) } : base;
  const H = height || canvas.clientHeight || 154;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const w = Math.ceil(W / cell), h = Math.ceil(H / cell);
  let a, ids;
  if (accent === ink) {
    // one ink only: skip the per-part pass (half the work). A tiny light pool keeps the floor unlit.
    a = tones(w, h, cameraParts(s.scene, s.part, { ...s.view, dark: true, pool: 1e-4 }).shade, W / H);
    ids = new Int8Array(w * h);
  } else {
    ({ a, ids } = tonesParts(w, h, cameraParts(s.scene, s.part, { ...s.view, dark: true }), W / H));
  }
  const lit = flip(a);
  for (let i = 0; i < lit.length; i++) if (ids[i] === -1) lit[i] = 1; // no floor: the object stands on the tile
  matrix(g, lit, w, h, cell, ink, (x, y, d) => (ids[y * w + x] === 1 ? accent : ink));
}

// Print text (the MK mark) as squares, cropped, one letter in the accent.
export function printMark(canvas, { cell = 8, height } = {}) {
  const H = height || canvas.clientHeight;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const w = Math.ceil(W / cell), h = Math.ceil(H / cell);
  const draw = (letters) =>
    paint(w, h, (p, pw, ph) => {
      p.fillStyle = '#000';
      // size the full "MK" to fit the canvas with a margin, then draw `letters` at the same size
      let size = ph * 0.8;
      p.font = `500 ${size}px "Inter Tight", Inter, sans-serif`;
      size *= Math.min(1, (pw * 0.82) / p.measureText('MK').width);
      p.font = `500 ${size}px "Inter Tight", Inter, sans-serif`;
      p.textBaseline = 'middle';
      const full = p.measureText('MK').width;
      p.fillText(letters, (pw - full) / 2, ph * 0.54);
    });
  const all = draw('MK');
  const m = draw('M');
  matrix(g, all, w, h, cell, '#e6e9ee', (x, y) => (m[y * w + x] < 0.5 ? '#e6e9ee' : ACCENT));
}

// Print a logo image (transparent PNG/SVG) as squares.
export function printLogo(canvas, src, { cell = 4, height, colour = '#e6e9ee' } = {}) {
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    const H = height || canvas.clientHeight;
    const { g, W } = fit(canvas, H);
    g.clearRect(0, 0, W, H);
    const w = Math.ceil(W / cell), h = Math.ceil(H / cell);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const p = c.getContext('2d', { willReadFrequently: true });
    // SVGs without width/height report 0 (Firefox) or 150 (Safari); fall back to a square.
    const iw0 = img.naturalWidth || img.width || 512, ih0 = img.naturalHeight || img.height || 512;
    const scale = Math.min((w * 0.9) / iw0, (h * 0.9) / ih0);
    const iw = iw0 * scale, ih = ih0 * scale;
    p.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih);
    const data = p.getImageData(0, 0, w, h).data;
    const a = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) a[i] = 1 - data[i * 4 + 3] / 255; // ink where the logo is opaque
    matrix(g, a, w, h, cell, colour);
    canvas.dispatchEvent(new Event('np:drawn'));
  };
  img.onerror = () => canvas.dispatchEvent(new Event('np:drawn'));
  img.src = src;
}

// A chessboard edge: two rows of board squares that fade out toward both sides, printed as squares.
export function printBoardEdge(canvas, { cell = 6, square = 8, ink = '#2b313c', dir = 'down', t = null } = {}) {
  const H = canvas.clientHeight;
  const { g, W } = fit(canvas, H);
  g.clearRect(0, 0, W, H);
  const w = Math.ceil(W / cell), h = Math.ceil(H / cell);
  const a = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dark = (Math.floor(x / square) + Math.floor(y / square)) % 2 === 0;
    const u = x / (w - 1), fade = Math.sin(Math.PI * u) ** 1.5, down = dir === 'up' ? (y + 1) / h : 1 - y / h;
    const glow = t === null ? 0 : 0.35 * Math.exp(-(((u - t) * 6) ** 2));
    a[y * w + x] = dark ? 1 - Math.min(1, (0.85 + glow) * fade * down + glow * 0.4 * down) : 1;
  }
  matrix(g, a, w, h, cell, ink);
}

export { ACCENT, ACCENT_2 };
