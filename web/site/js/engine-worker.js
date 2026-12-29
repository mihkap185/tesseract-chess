// Runs the Tesseract WebAssembly engine off the main thread.
// Messages in: UCI command strings. Messages out: {type:'ready', threads} | {type:'line', line} | {type:'done'}.
// engine-worker.js?threads=N asks for the multi-core engine: it can be told to "stop" and it thinks with N threads.
// Where the browser does not allow that, the one-core engine answers instead (threads: 0, "stop" does nothing).
const want = +new URLSearchParams(self.location.search).get('threads') || 0;
let threads = self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined' ? want : 0;

let mod = null;
const queue = [];

function run(cmd) {
  mod.ccall('web_uci', null, ['string'], [cmd]);
  if (!threads && cmd.startsWith('go')) postMessage({ type: 'done' });
}

function start() {
  const file = threads ? '/engine/tesseract-mt.js' : '/engine/tesseract.js';
  importScripts(file);
  return TesseractEngine({
    threads,
    print: (line) => postMessage({ type: 'line', line }),
    printErr: () => {},
    locateFile: (p) => '/engine/' + p,
    mainScriptUrlOrBlob: self.location.origin + file,
  }).then((m) => {
    m.ccall('web_init', 'number', ['number'], [threads ? 64 : 32]);
    mod = m;
    if (threads) run('setoption name Threads value ' + threads);
    postMessage({ type: 'ready', threads });
    while (queue.length) run(queue.shift());
  });
}
// some browsers allow shared memory but never finish starting the threads: don't wait for ever
const slow = () => new Promise((_, no) => setTimeout(() => no(new Error('slow start')), 15000));
(threads ? Promise.race([start(), slow()]) : start()).catch((e) => {
  if (!threads || mod) throw e;
  threads = 0; // e.g. not enough memory for the big one
  return start();
});

onmessage = (e) => (mod ? run(e.data) : queue.push(e.data));
