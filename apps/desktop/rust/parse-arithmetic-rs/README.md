# parse-arithmetic-rs

**Verification artifact, not a desktop backend.** Zenith's palette still imports the original TypeScript parser. Rust Anything generated `index.cjs` for Node; its benchmark includes that call boundary. Do not import the loader in Svelte, expose Node to a web page, or run `enable` or a second `go` against the finished port in a production checkout. The latter can rewrite the caller.

## Reproduce

The original scaffold came from `rust-anything go -- node scripts/measure-palette-calc.mjs` in `apps/desktop`. It selected `parseArithmetic` from the real palette calculator. `TASK.md` records the profile pick, `test-inputs.jsonl` the workload inputs, `cases.jsonl` the observed original results, and `report/` the gate and speed evidence. The manifest's relative root points to `apps/desktop` in any clone.

Rust Anything 5.0.2; install the matching Wasm tools, then use the original records from this crate:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo test --locked
rust-anything build .
rust-anything diff .
rust-anything gate . --json
rust-anything fuzz . --cases 1000 --seed 42 --json
rust-anything bench . --json
rust-anything report .
```

`go` refuses speeds below 1.0×. Clearing that threshold in Node is not a desktop speedup. The gate covers the recorded inputs, not every possible string. Another 18,432 arithmetic combinations agreed, but two boundary differences were observed: the generated scalar binding rejects lone surrogates before parsing (`1+2` plus U+D800: TypeScript gives NaN), and deeply nested valid parentheses can exhaust the JavaScript stack while the iterative Rust parser still returns a value.
