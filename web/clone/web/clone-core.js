// Mihir's clone, minus the browser parts: board -> networks -> chances for every legal move.
// Works in a Web Worker and in Node (for tests). Based on Maia-2 and Maia4All; GPL-3.0, see LICENSE.
(function (root) {
  const FILES = 'abcdefgh';
  const sqIdx = (s) => FILES.indexOf(s[0]) + 8 * (+s[1] - 1);
  // The networks always look from the side to move, so Black's positions are turned upside down.
  const flipMove = (m) => m[0] + (9 - m[1]) + m[2] + (9 - m[3]) + (m[4] || '');
  // Same square the training data used: set after every double pawn push, even when nobody can capture.
  function epSquare(fen, last) {
    if (!last) { const e = fen.split(' ')[3]; return e === '-' ? null : e; }
    const rows = fen.split(' ')[0].split('/'), to = last.slice(2, 4);
    if (last[0] !== last[2] || Math.abs(last[1] - last[3]) !== 2) return null;
    let f = 0;
    for (const ch of rows[8 - to[1]]) {
      if (/\d/.test(ch)) f += +ch;
      else { if (f === FILES.indexOf(to[0])) return ch.toLowerCase() === 'p' ? to[0] + (+last[1] + +last[3]) / 2 : null; f++; }
    }
    return null;
  }
  function planes(fen, last, out) {   // 64 squares x 18 planes
    out.fill(0);
    const [place, turn, castling] = fen.split(' '), black = turn === 'b';
    place.split('/').forEach((row, i) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { f += +ch; continue; }
        const white = ch === ch.toUpperCase(), r = black ? i : 7 - i;
        out[(r * 8 + f) * 18 + 'PNBRQK'.indexOf(ch.toUpperCase()) + (white !== black ? 0 : 6)] = 1;
        f++;
      }
    });
    const rights = black ? 'kqKQ' : 'KQkq', ep = epSquare(fen, last);
    for (let s = 0; s < 64; s++) {
      out[s * 18 + 12] = 1;
      for (let i = 0; i < 4; i++) if (castling.includes(rights[i])) out[s * 18 + 13 + i] = 1;
    }
    if (ep) out[sqIdx(black ? ep[0] + (9 - ep[1]) : ep) * 18 + 17] = 1;
  }
  const softmax = (z) => { let m = -Infinity, s = 0; for (const v of z) if (v > m) m = v; const o = new Float64Array(z.length); for (let i = 0; i < z.length; i++) s += o[i] = Math.exp(z[i] - m); for (let i = 0; i < o.length; i++) o[i] /= s; return o; };

  class CloneCore {
    constructor(mod, info, rapid, enriched) {
      this.mod = mod; this.info = info; this.index = new Map(info.vocab.map((m, i) => [m, i]));
      const put = (u8) => { const p = mod._malloc(u8.length); mod.HEAPU8.set(u8, p); return p; };
      this.rapid = put(rapid); this.enriched = put(enriched);
      this.inp = mod._malloc(64 * 18 * 4); this.out = mod._malloc(1880 * 2 * 4);
    }
    run(file, people) {
      this.mod._net_run(file, this.inp, people, this.out);
      const z = this.mod.HEAPF32.slice(this.out / 4, this.out / 4 + 1880 * people);
      return Array.from({ length: people }, (_, p) => softmax(z.subarray(1880 * p, 1880 * (p + 1))));
    }
    // { move: chance } from the two networks
    network(fen, last, legal, early = false) {
      planes(fen, last, this.mod.HEAPF32.subarray(this.inp / 4, this.inp / 4 + 64 * 18));
      const [plain, tuned] = this.run(this.rapid, 2), [me] = this.run(this.enriched, 1);
      const { tuned: t } = this.info, share = early ? this.info.earlyShare : this.info.share, black = fen.split(' ')[1] === 'b', p = {};
      let sum = 0;
      for (const m of legal) {
        const i = this.index.get(black ? flipMove(m) : m);
        sum += p[m] = (1 - share) * ((1 - t) * plain[i] + t * tuned[i]) + share * me[i];
      }
      for (const m of legal) p[m] /= sum;
      return p;
    }
    book(fen) { return this.info.book[fen.split(' ').slice(0, 3).join(' ')] || null; }
    // The networks never trained on the first 10 half-moves, and like to put a knight straight back where it started.
    // He did that once in 925 early moves, so it is only allowed when everything else is clearly worse.
    goesHome(fen, m) {
      const rows = fen.split(' ')[0].split('/'), at = (s) => { let f = 0; for (const ch of rows[8 - s[1]]) { if (/\d/.test(ch)) f += +ch; else { if (f === FILES.indexOf(s[0])) return ch; f++; } if (f > FILES.indexOf(s[0])) return null; } return null; };
      const pc = at(m.slice(0, 2)), to = FILES.indexOf(m[2]);
      return (pc >= 'a' ? m[3] === '8' && 'rnbqkbnr'[to] === pc : m[3] === '1' && 'RNBQKBNR'[to] === pc);
    }
    // Make moves that throw the game away less likely, as often as he avoids them. lost(m) = winning chances after m.
    care(p, winAfter, earlyFen = null) {
      const home = (m) => !!earlyFen && this.goesHome(earlyFen, m), all = Object.keys(p);
      const rest = 1 - all.filter(home).reduce((a, m) => a + p[m], 0);
      let ms = all.filter((m) => p[m] > (home(m) ? 0.01 : 0.01 * rest));
      const val = new Map(ms.map((m) => [m, winAfter(m)])), other = Math.max(...ms.filter((m) => !home(m)).map((m) => val.get(m)));
      ms = ms.filter((m) => !home(m) || val.get(m) > other + this.info.homeNeeds);
      const v = ms.map((m) => val.get(m)), best = Math.max(...v);
      const q = ms.map((m, i) => p[m] * Math.exp(-this.info.care * (best - v[i]))), s = q.reduce((a, b) => a + b, 0);
      return Object.fromEntries(ms.map((m, i) => [m, q[i] / s]));
    }
  }
  root.CloneCore = CloneCore;
  if (typeof module !== 'undefined') module.exports = { CloneCore, planes };
})(typeof self !== 'undefined' ? self : globalThis);
