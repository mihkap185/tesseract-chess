// "How the Mihir bot works": three real positions from Mihir's games that the bot had not trained on (web/clone/src/showcase.py).
// moves: [move, squares, chance in %]. The chances come from the version that never saw these games.
const SHOTS = [
  {
    fen: '2k4r/p4ppp/2pbp3/4Q3/1q2P3/7P/PPP2PK1/R1B5', played: 'Qxg7', best: 'a3',
    moves: [['Qxg7', 'e5g7', 77], ['Qc3', 'e5c3', 13], ['Qg5', 'e5g5', 4], ['a3', 'a2a3', 3]],
    note: 'There is a free pawn on g7. Mihir takes it, and Black takes on e4 with check. The bot saw that coming.',
  },
  {
    fen: 'r3k2r/1ppbnp2/p1p4p/4q1p1/4P3/2N1B2P/PPP2PP1/R2Q1RK1', played: 'Bd4', best: 'Bd4',
    moves: [['Bd4', 'e3d4', 88], ['f4', 'f2f4', 4], ['Qd4', 'd1d4', 3], ['Re1', 'f1e1', 1]],
    note: 'Black\'s queen and rook are on the same diagonal. Mihir skewers them and wins the rook. The bot expected it.',
  },
  {
    fen: '4r1k1/5pp1/1pp2n1p/8/1P1pP3/rP1N1P2/6PP/1R2K2R', played: 'Kd2', best: 'Kd2',
    moves: [['O-O', 'e1g1', 80], ['Kd2', 'e1d2', 7], ['Kf2', 'e1f2', 7], ['Ke2', 'e1e2', 4]],
    note: 'A miss. The bot was sure Mihir would castle. Mihir walked the king up the board, which was also Tesseract\'s choice.',
  },
];
const FILES = 'abcdefgh', $ = (id) => document.getElementById(id);
let set = 'cburnett';
try { set = JSON.parse(localStorage.getItem('tesseract.v1'))?.set || set; } catch { /* private mode */ }

function arrow(uci, color, width, opacity) {
  const at = (s) => [FILES.indexOf(s[0]) + 0.5, 8.5 - s[1]];
  const [x1, y1] = at(uci.slice(0, 2)), [x2, y2] = at(uci.slice(2)), L = Math.hypot(x2 - x1, y2 - y1), dx = (x2 - x1) / L, dy = (y2 - y1) / L;
  const p = (along, side) => `${(x1 + dx * along - dy * side).toFixed(3)},${(y1 + dy * along + dx * side).toFixed(3)}`, w = width / 2, n = L - 0.42;
  return `<polygon points="${[p(0.2, w), p(n, w), p(n, w * 3.4), p(L - 0.06, 0), p(n, -w * 3.4), p(n, -w), p(0.2, -w)].join(' ')}" fill="${color}" opacity="${opacity}"/>`;
}
function show(i) {
  const s = SHOTS[i], squares = [];
  s.fen.split('/').forEach((row, r) => {
    let f = 0;
    const cell = (pc) => { squares.push(`<div class="sq${(r + f) % 2 ? ' dk' : ''}">${pc ? `<img class="pc" src="/pieces/${set}/${pc}.svg" alt="" draggable="false">` : ''}</div>`); f++; };
    for (const ch of row) if (/\d/.test(ch)) for (let k = 0; k < +ch; k++) cell(); else cell((ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase());
  });
  const move = (m) => s.moves.find(([x]) => x === m)[1], guess = s.moves[0][0];
  $('mh-board').innerHTML = squares.join('') + `<svg viewBox="0 0 8 8" aria-hidden="true">${
    guess !== s.played ? arrow(move(guess), '#e6e9ee', 0.16, 0.75) : ''}${s.best !== s.played ? arrow(move(s.best), '#0070ff', 0.16, 0.85) : ''}${arrow(move(s.played), '#12b5a6', 0.2, 0.85)}</svg>`;
  $('mh-board').setAttribute('aria-label', `Chess position, White to move. Mihir played ${s.played}. Tesseract's best move is ${s.best}. The bot's first guess was ${guess}.`);
  $('mh-rows').innerHTML = s.moves.map(([m, , p]) => {
    const tags = (m === s.played ? '<i class="mh-him">Mihir played</i>' : '') + (m === s.best ? '<i class="mh-best">Tesseract\'s best</i>' : '');
    return `<li${m === s.played ? ' class="him"' : ''}><b>${m}</b><span class="mh-bar" style="--n:${Math.max(1, Math.round(p / 5))}"></span><em>${p}%</em><span class="mh-tags">${tags}</span></li>`;
  }).join('');
  $('mh-note').textContent = s.note;
  document.querySelectorAll('#mh-tabs button').forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
}
document.querySelectorAll('#mh-tabs button').forEach((b, i) => (b.onclick = () => show(i)));
show(0);
$('mh-play').onclick = () => {
  const b = document.querySelector('#opp [data-opp="clone"]');
  document.querySelector('#modes [data-mode="play"]').click();
  if (b.getAttribute('aria-pressed') !== 'true') b.click(); // a game against Mihir that is already going stays
  $('play').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
};
