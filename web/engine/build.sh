#!/bin/bash
# Builds the browser engine (net embedded as /net.nnue). Needs Emscripten (em++).
#   web/site/engine/tesseract.js + .wasm      one core, works everywhere; search runs inside a Web Worker
#   web/site/engine/tesseract-mt.js + .wasm   several cores; needs a cross-origin isolated page (web/site/_headers)
set -e
cd "$(dirname "$0")/../.."
SRC=$(ls src/*.cpp | grep -v main.cpp)
COMMON="-std=c++20 -O3 -DNDEBUG -msimd128 -msse2 -flto -DNNUE_HIDDEN=512 -DNNUE_KB=1 --embed-file nets/default.nnue@/net.nnue
  -sENVIRONMENT=web,worker -sMODULARIZE=1 -sEXPORT_NAME=TesseractEngine -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_RUNTIME_METHODS=ccall,cwrap"
em++ $COMMON $SRC web/engine/web.cpp -sINITIAL_MEMORY=32MB -sSTACK_SIZE=16MB \
  -sEXPORTED_FUNCTIONS=_web_init,_web_uci,_web_rules -o web/site/engine/tesseract.js &
em++ $COMMON -pthread -Wno-pthreads-mem-growth $SRC web/engine/web.cpp -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=512MB -sSTACK_SIZE=2MB \
  "-sPTHREAD_POOL_SIZE=(Module['threads']||4)+2" -sDEFAULT_PTHREAD_STACK_SIZE=2MB \
  -sINCOMING_MODULE_JS_API=print,printErr,locateFile,mainScriptUrlOrBlob \
  -sEXPORTED_FUNCTIONS=_web_init,_web_uci -o web/site/engine/tesseract-mt.js &
wait %1; wait %2
ls -la web/site/engine/
