// Builds site/data/openings.json from the Lichess opening list (github.com/lichess-org/chess-openings, CC0).
// Key: the first four FEN fields of the position after the opening's moves. Value: [eco, name].
// Usage: node make_openings.js <node build of the engine (emcc -sENVIRONMENT=node)> <dir with a.tsv..e.tsv> <out.json>
const fs = require('fs');
const [modPath, dir, out] = process.argv.slice(2);
const FILES = 'abcdefgh';
require(modPath)().then((m) => {
  m.ccall('web_init', 'number', ['number'], [1]);
  const rules = (moves) => JSON.parse(m.ccall('web_rules', 'string', ['string'], ['startpos' + (moves.length ? ' moves ' + moves.join(' ') : '')]));
  const board = (fen) => {
    const b = {};
    fen.split(' ')[0].split('/').forEach((row, i) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { b[FILES[f] + (8 - i)] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase(); f++; } } });
    return b;
  };
  const san = (r, uci) => {
    const b = board(r.fen), from = uci.slice(0, 2), to = uci.slice(2, 4), promo = uci[4], pc = b[from], t = pc[1];
    if (t === 'K' && Math.abs(FILES.indexOf(from[0]) - FILES.indexOf(to[0])) === 2) return to[0] === 'g' ? 'O-O' : 'O-O-O';
    const cap = !!b[to] || (t === 'P' && from[0] !== to[0]);
    if (t === 'P') return (cap ? from[0] + 'x' : '') + to + (promo ? '=' + promo.toUpperCase() : '');
    const rivals = r.moves.filter((x) => x !== uci && x.slice(2, 4) === to && b[x.slice(0, 2)] === pc);
    let dis = '';
    if (rivals.length) dis = !rivals.some((x) => x[0] === from[0]) ? from[0] : !rivals.some((x) => x[1] === from[1]) ? from[1] : from;
    return t + dis + (cap ? 'x' : '') + to;
  };
  const map = {};
  let n = 0, bad = 0;
  for (const x of 'abcde') {
    for (const line of fs.readFileSync(`${dir}/${x}.tsv`, 'utf8').split('\n').slice(1)) {
      if (!line.trim()) continue;
      const [eco, name, pgn] = line.split('\t');
      const toks = pgn.split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t)).map((t) => t.replace(/[+#!?]/g, ''));
      const moves = [];
      let ok = true;
      for (const tok of toks) {
        const r = rules(moves);
        const mv = r.moves.find((u) => san(r, u) === tok);
        if (!mv) { ok = false; break; }
        moves.push(mv);
      }
      if (!ok) { bad++; continue; }
      map[rules(moves).fen.split(' ').slice(0, 4).join(' ')] = [eco, name];
      n++;
    }
  }
  fs.writeFileSync(out, JSON.stringify(map));
  console.log(`openings: ${n} ok, ${bad} failed, ${Object.keys(map).length} positions`);
});
