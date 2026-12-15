#!/bin/bash
# Builds the browser engine: web/site/engine/tesseract.js + tesseract.wasm (net embedded as /net.nnue).
# Needs Emscripten (em++). Single thread; search runs inside a Web Worker.
set -e
cd "$(dirname "$0")/../.."
SRC=$(ls src/*.cpp | grep -v main.cpp)
em++ -std=c++20 -O3 -DNDEBUG -msimd128 -msse2 -flto \
  -DNNUE_HIDDEN=512 -DNNUE_KB=1 \
  $SRC web/engine/web.cpp \
  --embed-file nets/default.nnue@/net.nnue \
  -sENVIRONMENT=web,worker -sMODULARIZE=1 -sEXPORT_NAME=TesseractEngine \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sSTACK_SIZE=16MB \
  -sEXPORTED_FUNCTIONS=_web_init,_web_uci,_web_rules \
  -sEXPORTED_RUNTIME_METHODS=ccall,cwrap \
  -o web/site/engine/tesseract.js
ls -la web/site/engine/
