// The referee's rules against the engine's own (web/site/engine), on random games: same legal moves, same endings.
import { readFileSync } from 'node:fs';
import { Game, legalMoves, inCheck } from '../src/rules.js';
const dir = new URL('../../web/site/engine/', import.meta.url);
// the engine file is made for browsers: give it just enough of one
globalThis.window = globalThis; globalThis.document = { currentScript: { src: dir.href + 'tesseract.js' } };
globalThis.fetch = async (u) => new Response(readFileSync(new URL(u)), { headers: { 'content-type': 'application/wasm' } });
const TesseractEngine = new Function(readFileSync(new URL('tesseract.js', dir), 'utf8') + ';return TesseractEngine')();
const eng = await TesseractEngine({ print() {}, printErr() {} });
eng.ccall('web_init', 'number', ['number'], [1]);
const rules = (mv) => JSON.parse(eng.ccall('web_rules', 'string', ['string'], ['startpos' + (mv.length ? ' moves ' + mv.join(' ') : '')]));
let seed = +(process.argv[2] || 1); const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
let bad = 0, positions = 0; const ends = {}; const t0 = Date.now();
for (let g = 0; g < 1e9 && Date.now() - t0 < 25000 && bad < 5; g++) {
  const mv = [], game = new Game(), keys = [];
  for (;;) {
    const r = rules(mv), mine = legalMoves(game.p);
    positions++;
    keys.push(r.fen.split(' ').slice(0, 4).join(' '));
    const rep = keys.filter((k) => k === keys.at(-1)).length;
    const want = !r.moves.length ? (r.check ? 'checkmate' : 'stalemate') : r.insufficient ? 'insufficient material' : +r.fen.split(' ')[4] >= 100 ? 'the fifty-move rule' : rep >= 3 ? 'threefold repetition' : null;
    const got = game.outcome()?.why ?? null;
    if ([...mine].sort().join() !== [...r.moves].sort().join() || want !== got || r.check !== inCheck(game.p)) { bad++; console.log('MISMATCH', mv.join(' '), '|', want, got); break; }
    if (want) { ends[want] = (ends[want] || 0) + 1; break; }
    // half the time prefer captures and shuffles, to reach bare endings and repetitions
    const m = mine[Math.floor(rnd() * mine.length)];
    mv.push(m); game.push(m);
  }
}
console.log(`${positions} positions, ${bad} mismatches, endings: ${JSON.stringify(ends)}`);
process.exit(bad ? 1 : 0);
