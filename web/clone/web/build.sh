#!/bin/bash
# Builds clone-net.js + clone-net.wasm. Needs Emscripten.
set -e; cd "$(dirname "$0")"
em++ -std=c++20 -O3 -ffast-math -fno-finite-math-only -msimd128 net.cpp -sENVIRONMENT=web,worker,node -sMODULARIZE=1 -sEXPORT_NAME=CloneNet \
  -sINITIAL_MEMORY=64MB -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB -sEXPORTED_FUNCTIONS=_net_run,_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32 -o clone-net.js
ls -la clone-net.*
