// node web/check.js : compares this code with PyTorch on the positions from src/check_web.py
const fs = require('fs'), path = require('path');
const { CloneCore } = require('./clone-core.js'), CloneNet = require('./clone-net.js');
(async () => {
  const rd = (f) => new Uint8Array(fs.readFileSync(path.join(__dirname, f)));
  const core = new CloneCore(await CloneNet(), JSON.parse(fs.readFileSync(path.join(__dirname, 'clone.json'))), rd('rapid.bin'), rd('enriched.bin'));
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/web_check.json')));
  const top = (p) => Object.keys(p).reduce((a, b) => (p[b] > p[a] ? b : a));
  let worst = 0, same = 0, sameFull = 0, tv = 0; const t = performance.now();
  for (const c of list) {
    const p = core.network(c.fen, c.last, Object.keys(c.p));
    for (const m in p) { worst = Math.max(worst, Math.abs(p[m] - c.p[m])); tv += Math.abs(p[m] - c.full[m]) / 2; }
    same += top(p) === top(c.p); sameFull += top(p) === top(c.full);
  }
  console.log(`${list.length} positions, ${((performance.now() - t) / list.length).toFixed(0)} ms each`);
  console.log(`same top move as PyTorch at 8 bits: ${same}; as full precision: ${sameFull}`);
  console.log(`largest difference in any chance: ${worst.toExponential(2)}; average shift from rounding ${(100 * tv / list.length).toFixed(2)}%`);
  if (worst > 2e-3) { console.log('FAIL'); process.exit(1); } console.log('PASS');
})();
