// The rules of chess, just enough to referee: legal moves and game endings from a list of moves like "e2e4", "e7e8q".
// Squares are 0..63 (a1 = 0, h8 = 63). Pieces are letters, uppercase = White.
const sqName = (s) => 'abcdefgh'[s & 7] + ((s >> 3) + 1);
const sqAt = (n) => n.charCodeAt(0) - 97 + (n.charCodeAt(1) - 49) * 8;
const isWhite = (p) => p !== '' && p < 'a';
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const step = (s, df, dr) => { const f = (s & 7) + df, r = (s >> 3) + dr; return f < 0 || f > 7 || r < 0 || r > 7 ? -1 : r * 8 + f; };

export function startPosition() {
  const b = Array(64).fill('');
  'RNBQKBNR'.split('').forEach((p, i) => { b[i] = p; b[i + 8] = 'P'; b[i + 48] = 'p'; b[i + 56] = p.toLowerCase(); });
  return { b, white: true, castle: 'KQkq', ep: -1, fifty: 0 };
}

function attacked(b, s, byWhite) {
  const has = (t, letter) => t >= 0 && b[t] === (byWhite ? letter : letter.toLowerCase());
  const dr = byWhite ? -1 : 1; // a pawn attacks forward, so look backward from the square
  if (has(step(s, 1, dr), 'P') || has(step(s, -1, dr), 'P')) return true;
  if (KNIGHT.some(([f, r]) => has(step(s, f, r), 'N')) || KING.some(([f, r]) => has(step(s, f, r), 'K'))) return true;
  for (const [dirs, letter] of [[ROOK, 'R'], [BISHOP, 'B']]) {
    for (const [f, r] of dirs) {
      let t = step(s, f, r);
      while (t >= 0 && !b[t]) t = step(t, f, r);
      if (has(t, letter) || has(t, 'Q')) return true;
    }
  }
  return false;
}
export const inCheck = (p) => attacked(p.b, p.b.indexOf(p.white ? 'K' : 'k'), !p.white);

// the position after a move; the move must be at least pseudo-legal
export function apply(p, m) {
  const from = sqAt(m), to = sqAt(m.slice(2)), b = p.b.slice(), pc = b[from], kind = pc.toUpperCase();
  const pawn = kind === 'P', capture = b[to] !== '' || (pawn && to === p.ep);
  if (pawn && to === p.ep) b[to + (p.white ? -8 : 8)] = '';
  b[to] = m[4] ? (p.white ? m[4].toUpperCase() : m[4]) : pc;
  b[from] = '';
  if (kind === 'K' && Math.abs(to - from) === 2) { // castling: bring the rook over
    const [rf, rt] = to > from ? [to + 1, to - 1] : [to - 2, to + 1];
    b[rt] = b[rf]; b[rf] = '';
  }
  let castle = p.castle;
  for (const [s, gone] of [[0, 'Q'], [4, 'KQ'], [7, 'K'], [56, 'q'], [60, 'kq'], [63, 'k']])
    if (from === s || to === s) castle = [...castle].filter((c) => !gone.includes(c)).join('');
  // the en passant square only counts when an enemy pawn stands ready to take
  let ep = -1;
  if (pawn && Math.abs(to - from) === 16) {
    const foe = p.white ? 'p' : 'P';
    if ([-1, 1].some((d) => { const t = step(to, d, 0); return t >= 0 && b[t] === foe; })) ep = (from + to) / 2;
  }
  return { b, white: !p.white, castle, ep, fifty: pawn || capture ? 0 : p.fifty + 1 };
}

export function legalMoves(p) {
  const out = [], b = p.b;
  const add = (from, to, promo = '') => {
    const m = sqName(from) + sqName(to) + promo;
    const n = apply(p, m);
    if (!attacked(n.b, n.b.indexOf(p.white ? 'K' : 'k'), n.white)) out.push(m);
  };
  for (let s = 0; s < 64; s++) {
    const pc = b[s];
    if (!pc || isWhite(pc) !== p.white) continue;
    const free = (t) => t >= 0 && (!b[t] || isWhite(b[t]) !== p.white);
    const kind = pc.toUpperCase();
    if (kind === 'P') {
      const up = p.white ? 1 : -1, rank = s >> 3;
      const go = (t) => (t >> 3 === (p.white ? 7 : 0) ? ['q', 'r', 'b', 'n'].forEach((x) => add(s, t, x)) : add(s, t));
      const one = step(s, 0, up);
      if (one >= 0 && !b[one]) {
        go(one);
        const two = step(one, 0, up);
        if (rank === (p.white ? 1 : 6) && !b[two]) go(two);
      }
      for (const d of [-1, 1]) { const t = step(s, d, up); if (t >= 0 && ((b[t] && free(t)) || t === p.ep)) go(t); }
    } else if (kind === 'N' || kind === 'K') {
      for (const [f, r] of kind === 'N' ? KNIGHT : KING) { const t = step(s, f, r); if (free(t)) add(s, t); }
      if (kind === 'K' && !attacked(b, s, !p.white)) {
        if (p.castle.includes(p.white ? 'K' : 'k') && !b[s + 1] && !b[s + 2] && !attacked(b, s + 1, !p.white)) add(s, s + 2);
        if (p.castle.includes(p.white ? 'Q' : 'q') && !b[s - 1] && !b[s - 2] && !b[s - 3] && !attacked(b, s - 1, !p.white)) add(s, s - 2);
      }
    } else {
      for (const [f, r] of (kind !== 'B' ? ROOK : []).concat(kind !== 'R' ? BISHOP : [])) {
        let t = step(s, f, r);
        while (t >= 0 && !b[t]) { add(s, t); t = step(t, f, r); }
        if (free(t)) add(s, t);
      }
    }
  }
  return out;
}

const keyOf = (p) => p.b.map((x) => x || '.').join('') + p.white + p.castle + p.ep;
function insufficient(b) {
  const men = b.map((pc, s) => [pc, s]).filter(([pc]) => pc && pc.toUpperCase() !== 'K');
  if (men.some(([pc]) => 'PRQ'.includes(pc.toUpperCase()))) return false;
  if (men.length <= 1) return true;
  const shade = ([, s]) => ((s >> 3) + s) & 1; // two bishops, one each, on the same colour
  return men.length === 2 && men.every(([pc]) => pc.toUpperCase() === 'B') && men[0][0] !== men[1][0] && shade(men[0]) === shade(men[1]);
}

// one game, replayed from its moves
export class Game {
  constructor(moves = []) {
    this.p = startPosition();
    this.seen = new Map([[keyOf(this.p), 1]]);
    moves.forEach((m) => this.push(m));
  }
  get turn() { return this.p.white ? 'w' : 'b'; }
  isLegal(m) { return legalMoves(this.p).includes(m); }
  push(m) {
    this.p = apply(this.p, m);
    const k = keyOf(this.p);
    this.seen.set(k, (this.seen.get(k) || 0) + 1);
  }
  // same words and order as the website, so both sides always agree
  outcome() {
    if (!legalMoves(this.p).length) return inCheck(this.p) ? { winner: this.p.white ? 'b' : 'w', why: 'checkmate' } : { winner: null, why: 'stalemate' };
    if (insufficient(this.p.b)) return { winner: null, why: 'insufficient material' };
    if (this.p.fifty >= 100) return { winner: null, why: 'the fifty-move rule' };
    if (this.seen.get(keyOf(this.p)) >= 3) return { winner: null, why: 'threefold repetition' };
    return null;
  }
  // out of time: a draw if the other side has only a king, it could never checkmate
  timeout() {
    const other = this.p.white ? 'b' : 'w';
    const lone = !this.p.b.some((pc) => pc && isWhite(pc) === (other === 'w') && pc.toUpperCase() !== 'K');
    return lone ? { winner: null, why: 'timeout (the other side has only a king)' } : { winner: other, why: 'timeout' };
  }
}
