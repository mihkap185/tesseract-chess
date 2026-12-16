# Tesseract website

Static site (no build step) where people play Tesseract in the browser. Deployed to Cloudflare Pages from `web/site`.

- `site/` — the site: `index.html`, `css/site.css`, `js/app.js` (board, rules, game), `js/engine-worker.js` (engine in a Web Worker),
  `js/pictures.js` + `objects.js` + `tone.js` (pictures printed as squares), `engine/` (WebAssembly build), `pieces/`, `img/`.
- `engine/web.cpp` + `engine/build.sh` — the WebAssembly build of the engine (needs Emscripten). The browser engine is
  single-threaded with a 32 MB hash; its bench matches the native engine at the same hash size.
- `tools/logo.py` — draws the knight mark, favicons and share image.

Levels 1–9 use the engine's hidden `WebLevel` option (depth/node caps plus evaluation noise); level 10 is full strength.

Features: play Tesseract (10 levels, clocks) or a friend on the same device; analysis board with Tesseract's top 1–5
lines (engine `MultiPV`); game review (every position scored at full strength, accuracy, inaccuracies/mistakes/blunders,
evaluation graph); PGN/FEN import; board editor; puzzles from Tesseract's own games with a puzzle rating; opening names;
share links (`/#fen=...&moves=e2e4.e7e5&ply=2`, `/#puzzle=12`); right-click arrows and circles.
The engine runs in up to three Web Workers: the game, Tesseract's ideas, and game review.

## Mihir (the clone)

`site/clone/` is a bot that plays like Mihir: opponent "Mihir" and the "What Mihir would play" ideas. It runs in its own Web Worker
and downloads 43 MB (two 8-bit networks) only when someone first uses it. `worker.js` is the entry point, `clone-core.js` turns a
position into chances for each move, `clone-net.wasm` runs the networks, `clone.json` holds the settings and his opening book (no names).
The source, training code and test results are in `clone/` (`clone/web/install.sh` copies the built files here); after changing them, bump `CLONE_V` in `js/app.js`.
Built on Maia-2 and Maia4All (GPL-3.0), so the website is GPL-3.0 (`LICENSE` in this folder). The engine in `src/` stays MIT.

Local preview: `cd web/site && python3 -m http.server 8765`.
