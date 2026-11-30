## `parse-arithmetic-rs` in Rust

![parse-arithmetic-rs report card](card.svg)

| | |
| --- | --- |
| Unit | `src/features/palette/calculator/arithmetic.ts` (TypeScript/JavaScript) |
| Recorded cases matched | 427 / 427 |
| Speedup, call included | 1.1x (geometric mean) |
| Fallback to the original | 0.0% (0 of 427 cases) |
| Switched on | off |
| End state | not chosen |

| Function | Cases | Original per call | Rust per call | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `parseArithmetic` | 427 | 9.3 µs | 8.2 µs | 1.1x |

Measured with `rust-anything report` on x86_64, 12 cores, Windows: `diff` replays every recorded case, `bench` times them on both sides as callers call them. Reproduce: `rust-anything diff` and `rust-anything bench` in the crate folder.
