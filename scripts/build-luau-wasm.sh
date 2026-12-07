#!/usr/bin/env bash
set -euo pipefail

luau_source="${1:-.build/luau}"
build_dir="${2:-.build/luau-build}"

cp wasm/validate.cpp "$luau_source/CLI/src/Validate.cpp"
python3 - "$luau_source" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
sources = root / 'Sources.cmake'
text = sources.read_text()
old = 'CLI/src/Web.cpp)'
if old not in text:
    raise SystemExit('Luau Web target source block not found')
sources.write_text(text.replace(old, 'CLI/src/Web.cpp CLI/src/Validate.cpp)', 1))
cmake_file = root / 'CMakeLists.txt'
text = cmake_file.read_text()
old = '_checkScript"]'
if old not in text:
    raise SystemExit('Luau Web export list not found')
cmake_file.write_text(text.replace(old, '_checkScript","_validateScript"]', 1))
old = '-sSINGLE_FILE=1)'
if old not in text:
    raise SystemExit('Luau Web linker options not found')
cmake_file.write_text(cmake_file.read_text().replace(
    old,
    '-sSINGLE_FILE=1 -sMODULARIZE=1 -sEXPORT_NAME=createLuauModule -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sSTACK_SIZE=4194304)',
    1,
))
PY

emcmake cmake -S "$luau_source" -B "$build_dir" \
  -DCMAKE_BUILD_TYPE=Release \
  -DLUAU_BUILD_CLI=OFF \
  -DLUAU_BUILD_TESTS=OFF \
  -DLUAU_BUILD_WEB=ON
cmake --build "$build_dir" --target Luau.Web --config Release --parallel 2
find "$build_dir" -name 'Luau.Web.js' -exec cp {} luau-wasm.js \;
test -s luau-wasm.js
