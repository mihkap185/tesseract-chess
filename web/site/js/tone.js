/* Tone pictures and the screens that print them.
   Copy the functions you need into the page; do not link to this file.
   See references/worlds/tone.md for how to use them.

   A tone picture is a Float32Array of w*h values: 0 is full ink, 1 is bare page.
   Make one by lighting a form (camera + tones), by painting it (paint), or from
   a photograph (fromImage). Then print it with one screen: dots, matrix, bayer,
   atkinson, lineScreen or chars. */

/* Size a canvas for sharp drawing. Draw in CSS pixels afterwards. */
function fit(canvas, cssHeight) {
  const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(cssHeight * dpr);
  canvas.style.height = cssHeight + 'px';
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, W, H: cssHeight };
}

/* ---------- 1. Light a form ----------
   Describe the subject as a distance function: scene(x, y, z) returns how far
   that point is from the nearest surface. y is up, the floor is y = 0. */
const sphere = (x, y, z, r) => Math.hypot(x, y, z) - r;
const box = (x, y, z, a, b, c) => {                       // half-sizes a, b, c
  const dx = Math.abs(x) - a, dy = Math.abs(y) - b, dz = Math.abs(z) - c;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dy, dz), 0);
};
const cyl = (x, y, z, r, h) => {                          // upright, half-height h
  const d = Math.hypot(x, z) - r, e = Math.abs(y) - h;
  return Math.min(Math.max(d, e), 0) + Math.hypot(Math.max(d, 0), Math.max(e, 0));
};
const torus = (x, y, z, R, r) => Math.hypot(Math.hypot(x, z) - R, y) - r;   // lying flat
const blend = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4; };  // a soft join
const turn = (a, b, angle) => [a * Math.cos(angle) - b * Math.sin(angle), a * Math.sin(angle) + b * Math.cos(angle)];
/* Join shapes with Math.min(a, b). Cut b out of a with Math.max(a, -b).
   Keep only where both are with Math.max(a, b). Move a shape by subtracting
   its position from x, y, z. Repeat along x with x - spacing * Math.round(x / spacing). */

/* Returns shade(px, py): px runs -aspect..aspect, py runs -1..1 upward.
   On a light page the floor only catches shadows, so the object stands on the page.
   With dark: true the background is unlit and the floor holds a pool of light. */
function camera(scene, o = {}) {
  const eye = o.eye || [0, 1.4, 6], at = o.at || [0, 0.4, 0], zoom = o.zoom || 1.6, floor = o.floor ?? 0, dark = !!o.dark;
  const unit = v => { const l = Math.hypot(...v) || 1; return v.map(n => n / l); };
  const L = unit(o.light || [-0.6, 0.9, 0.5]);
  const f = unit([at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]]);
  const r = unit([-f[2], 0, f[0]]);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const shadow = (x, y, z) => {
    let res = 1, t = 0.03;
    for (let i = 0; i < 48 && t < 14; i++) {
      const h = scene(x + L[0] * t, y + L[1] * t, z + L[2] * t);
      if (h < 0.001) return 0;
      res = Math.min(res, 9 * h / t); t += Math.min(Math.max(h, 0.02), 0.4);
    }
    return res;
  };
  return (px, py) => {
    const d = unit([f[0] * zoom + r[0] * px + u[0] * py, f[1] * zoom + r[1] * px + u[1] * py, f[2] * zoom + r[2] * px + u[2] * py]);
    const tf = d[1] < -1e-4 ? (floor - eye[1]) / d[1] : Infinity;
    let t = 0, hit = false;
    for (let i = 0; i < 96; i++) {
      const h = scene(eye[0] + d[0] * t, eye[1] + d[1] * t, eye[2] + d[2] * t);
      if (h < 0.0015) { hit = true; break; }
      t += h; if (t > tf || t > 40) break;
    }
    if (hit && t < tf) {
      const x = eye[0] + d[0] * t, y = eye[1] + d[1] * t, z = eye[2] + d[2] * t, e = 0.003, c = scene(x, y, z);
      const n = unit([scene(x + e, y, z) - c, scene(x, y + e, z) - c, scene(x, y, z + e) - c]);
      const diff = Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
      const sh = diff > 0 ? shadow(x + n[0] * 0.02, y + n[1] * 0.02, z + n[2] * 0.02) : 0;
      return 0.1 + 0.9 * diff * sh;
    }
    if (tf < 40) {
      const x = eye[0] + d[0] * tf, z = eye[2] + d[2] * tf, s = shadow(x, floor + 0.02, z);
      if (dark) return 0.42 * s * Math.exp(-((x - at[0]) ** 2 + (z - at[2]) ** 2) / (o.pool || 6));
      return 1 - (1 - s) * 0.6;
    }
    return dark ? 0 : 1;
  };
}

/* Sample shade() into a tone picture of w by h cells. aspect is the drawn width over height. */
function tones(w, h, shade, aspect = w / h) {
  const a = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    a[y * w + x] = Math.min(1, Math.max(0, shade(((x + 0.5) / w * 2 - 1) * aspect, 1 - (y + 0.5) / h * 2)));
  return a;
}
/* On a dark page, light is the ink: render with dark: true, then flip. */
const flip = a => a.map(v => 1 - v);

/* ---------- 2. Or paint it ----------
   draw(g, w, h) paints greys on a hidden canvas. Gradients, blur and soft
   shapes are all fine here: nobody sees this canvas, only its print. */
function paint(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); draw(g, w, h);
  return fromImage(c, w, h);
}
/* ---------- 3. Or start from a photograph the user supplied (an <img> that has loaded) ---------- */
function fromImage(source, w, h, contrast = 1) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, a = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lum = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
    a[i] = Math.min(1, Math.max(0, (lum - 0.5) * contrast + 0.5));
  }
  return a;
}

/* ---------- The screens. Each prints tone picture a (w by h cells) in one ink. ---------- */

/* Halftone: a dot per cell, larger where the picture is darker. cell 4 to 6. */
function dots(g, a, w, h, cell, ink) {
  g.fillStyle = ink;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = 1 - a[y * w + x]; if (d < 0.03) continue;
    g.beginPath(); g.arc((x + 0.5) * cell, (y + 0.5) * cell, cell * 0.6 * Math.sqrt(d), 0, 7); g.fill();
  }
}
/* Matrix: a square per cell with a gap between, larger where the picture is darker, like a
   board of small lamps. cell 5 to 8. Pass colour(x, y, darkness) to tint cells, or leave it out. */
function matrix(g, a, w, h, cell, ink, colour) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = 1 - a[y * w + x]; if (d < 0.05) continue;
    const s = Math.max(1, (cell - 1) * Math.min(1, 0.35 + d * 0.75));
    g.fillStyle = colour ? colour(x, y, d) : ink; g.globalAlpha = colour ? 1 : Math.min(1, 0.25 + d);
    g.fillRect(x * cell + (cell - s) / 2, y * cell + (cell - s) / 2, s, s);
  }
  g.globalAlpha = 1;
}
/* Ordered dither: a regular woven pattern. cell 2 or 3. */
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
function bayer(g, a, w, h, cell, ink) {
  g.fillStyle = ink;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (a[y * w + x] < (BAYER[y & 3][x & 3] + 0.5) / 16) g.fillRect(x * cell, y * cell, cell, cell);
}
/* Atkinson dither: scattered grain with hard blacks, like an early Macintosh screen. cell 2 or 3. */
function atkinson(g, a, w, h, cell, ink) {
  const b = Float32Array.from(a); g.fillStyle = ink;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = b[i] < 0.5 ? 0 : 1, e = (b[i] - v) / 8;
    if (!v) g.fillRect(x * cell, y * cell, cell, cell);
    for (const [dx, dy] of [[1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]]) {
      const xx = x + dx, yy = y + dy; if (xx >= 0 && xx < w && yy < h) b[yy * w + xx] += e;
    }
  }
}
/* Line screen: horizontal lines that swell where the picture is darker, like an engraving.
   cell 2, every 3 gives lines 6px apart. rest is the line weight on bare page (0 for none). */
function lineScreen(g, a, w, h, cell, ink, every = 3, rest = 0) {
  g.fillStyle = ink;
  for (let y = 0; y < h; y += every) {
    const cy = (y + every / 2) * cell, half = every * cell * 0.46;
    g.beginPath();
    for (let x = 0; x < w; x++) g.lineTo(x * cell, cy - (1 - a[y * w + x]) * half - rest / 2);
    for (let x = w - 1; x >= 0; x--) g.lineTo(x * cell, cy + (1 - a[y * w + x]) * half + rest / 2);
    g.fill();
  }
}
/* Characters: a denser character where the picture is darker. Cells are cw by ch
   (about 0.6 : 1 for a monospace), so make the tone picture w = W / cw, h = H / ch
   and pass tones(w, h, shade, W / H). */
function chars(g, a, w, h, cw, ch, ink, ramp = ' .:-=+*#%@', font = 'ui-monospace, Menlo, monospace') {
  g.fillStyle = ink; g.font = ch + 'px ' + font; g.textBaseline = 'top';
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = ramp[Math.min(ramp.length - 1, Math.floor((1 - a[y * w + x]) * ramp.length))];
    if (c !== ' ') g.fillText(c, x * cw, y * ch);
  }
}

/* ---------- Added for this site: know which part of the subject each cell shows ----------
   part(x, y, z) returns an id for the surface at a hit point (0 = main body).
   Returns { a, ids } where ids[i] is the part id of cell i, or -1 for floor / background. */
function cameraParts(scene, part, o = {}) {
  const base = camera(scene, o);
  const eye = o.eye || [0, 1.4, 6], at = o.at || [0, 0.4, 0], zoom = o.zoom || 1.6, floor = o.floor ?? 0;
  const unit = v => { const l = Math.hypot(...v) || 1; return v.map(n => n / l); };
  const f = unit([at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]]);
  const r = unit([-f[2], 0, f[0]]);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const idAt = (px, py) => {
    const d = unit([f[0] * zoom + r[0] * px + u[0] * py, f[1] * zoom + r[1] * px + u[1] * py, f[2] * zoom + r[2] * px + u[2] * py]);
    const tf = d[1] < -1e-4 ? (floor - eye[1]) / d[1] : Infinity;
    let t = 0;
    for (let i = 0; i < 96; i++) {
      const x = eye[0] + d[0] * t, y = eye[1] + d[1] * t, z = eye[2] + d[2] * t, h = scene(x, y, z);
      if (h < 0.0015) return t < tf ? part(x, y, z) : -1;
      t += h; if (t > tf || t > 40) break;
    }
    return -1;
  };
  return { shade: base, idAt };
}
function tonesParts(w, h, cam, aspect = w / h) {
  const a = tones(w, h, cam.shade, aspect), ids = new Int8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    ids[y * w + x] = cam.idAt(((x + 0.5) / w * 2 - 1) * aspect, 1 - (y + 0.5) / h * 2);
  return { a, ids };
}

export { fit, sphere, box, cyl, torus, blend, turn, camera, tones, flip, paint, fromImage, dots, matrix, cameraParts, tonesParts };
