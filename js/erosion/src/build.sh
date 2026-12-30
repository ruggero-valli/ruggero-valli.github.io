#!/bin/sh
# Compiles the simulation core to WebAssembly and writes it, base64-encoded, to ../core.js.
# Needs the Zig compiler from PyPI, best installed in a virtual environment:
#   python3 -m venv env && . env/bin/activate && pip install ziglang==0.17.1
set -e
cd "$(dirname "$0")"

wasm=$(mktemp)
trap 'rm -f "$wasm"' EXIT

python3 -m ziglang cc --target=wasm32-wasi-musl -O3 -flto -s -mexec-model=reactor \
  -Wl,--initial-memory=33554432 -Wl,--max-memory=2147483648 \
  memory.c routing.c water_balance.c rock.c erosion.c rain.c -o "$wasm"

{
  echo '// The simulation core (folder src/), compiled to WebAssembly. Written by src/build.sh.'
  printf "self.CORE_WASM = '%s';\n" "$(base64 < "$wasm" | tr -d '\n')"
} > ../core.js
