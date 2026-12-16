#!/bin/bash
# Copies the browser version into a Tesseract checkout: web/install.sh ~/tesseract-chess
set -e; cd "$(dirname "$0")"
to="$1/web/site/clone"; mkdir -p "$to"
cp clone-net.js clone-net.wasm clone-core.js worker.js clone.json rapid.bin enriched.bin ../LICENSE "$to/"
chmod 644 "$to"/*
du -ch "$to"/* | tail -1
