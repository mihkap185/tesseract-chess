# Tesseract website

Static site (no build step) where people play Tesseract in the browser. Deployed to Cloudflare Pages from `web/site`.

- `site/` — the site: `index.html`, `css/site.css`, `js/app.js` (board, rules, game), `js/engine-worker.js` (engine in a Web Worker),
  `js/pictures.js` + `objects.js` + `tone.js` (pictures printed as squares), `engine/` (WebAssembly build), `pieces/`, `img/`.
- `engine/web.cpp` + `engine/build.sh` — the WebAssembly build of the engine (needs Emscripten). The browser engine is
  single-threaded with a 32 MB hash; its bench matches the native engine at the same hash size.
- `tools/logo.py` — draws the knight mark, favicons and share image.

Levels 1–9 use the engine's hidden `WebLevel` option (depth/node caps plus evaluation noise); level 10 is full strength.

Local preview: `cd web/site && python3 -m http.server 8765`.
