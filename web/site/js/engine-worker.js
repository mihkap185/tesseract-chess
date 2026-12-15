// Runs the Tesseract WebAssembly engine off the main thread.
// Messages in: UCI command strings. Messages out: {type:'ready'} | {type:'line', line} | {type:'done'}.
importScripts('/engine/tesseract.js');

let mod = null;
const queue = [];

function run(cmd) {
  mod.ccall('web_uci', null, ['string'], [cmd]);
  if (cmd.startsWith('go')) postMessage({ type: 'done' });
}

TesseractEngine({
  print: (line) => postMessage({ type: 'line', line }),
  printErr: () => {},
  locateFile: (p) => '/engine/' + p,
}).then((m) => {
  mod = m;
  mod.ccall('web_init', 'number', ['number'], [32]);
  postMessage({ type: 'ready' });
  while (queue.length) run(queue.shift());
});

onmessage = (e) => (mod ? run(e.data) : queue.push(e.data));
