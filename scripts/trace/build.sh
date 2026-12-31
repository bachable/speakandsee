#!/usr/bin/env bash
# Single-thread SIMD only. Only the live Explorer binary ships.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
rev=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
export RUSTUP_TOOLCHAIN=nightly-2026-12-15
export CARGO_PROFILE_RELEASE_TRIM_PATHS=all
export RUSTFLAGS="-C target-feature=+simd128"
out=$root/.tinyasr
repo=$out/upstream
if [[ ! -d "$repo/.git" ]]; then
  git init -q "$repo"
  git -C "$repo" remote add origin https://github.com/dkaraush/tinyasr.git
fi
if ! git -C "$repo" cat-file -e "$rev^{commit}" 2>/dev/null; then
  git -C "$repo" fetch --depth=1 --filter=blob:none origin "$rev"
fi
work=$(mktemp -d "$out/build.XXXXXX")
trap 'rm -rf "$work"' EXIT
# Only materialize the code. A full checkout would fetch the language packs.
(
  export GIT_INDEX_FILE="$work/index"
  git -C "$repo" read-tree "$rev"
  git -C "$repo" ls-tree -rz --name-only "$rev" Cargo.toml LICENSE src web/wasm |
    git -C "$repo" checkout-index --ignore-skip-worktree-bits --prefix="$work/" -z --stdin
)
cd "$work"
build_wasm() {
  (cd web/wasm && cargo build --offline --release --target wasm32-unknown-unknown)
  cp web/wasm/target/wasm32-unknown-unknown/release/tinyasr_web.wasm "$work/$1.wasm"
}
rustc --version
build_wasm rebuilt
cmp rebuilt.wasm "$root/public/engine/tinyasr.wasm"
git init -q
git apply "$root/scripts/trace/tinyasr.patch"
cp "$root/scripts/trace/trace.rs" src/trace.rs
build_wasm traced
if [[ ${1:-} == explorer || ${1:-} == live ]]; then
  git apply "$root/scripts/trace/explorer.patch"
  git apply "$root/scripts/trace/numerics.patch"
  if [[ $1 == live ]]; then
    git apply "$root/scripts/trace/live.patch"
    git apply "$root/scripts/trace/zapformer.patch"
    build_wasm live
    shasum -a 256 live.wasm
    mv live.wasm "$root/public/explorer/"
  else
    build_wasm explorer
    mv explorer.wasm "$out/"
  fi
fi
if cmp -s rebuilt.wasm traced.wasm; then echo "Missing instrumentation" >&2; exit 1; fi
shasum -a 256 rebuilt.wasm traced.wasm
mv rebuilt.wasm traced.wasm "$out/"
cp LICENSE "$out/LICENSE"
