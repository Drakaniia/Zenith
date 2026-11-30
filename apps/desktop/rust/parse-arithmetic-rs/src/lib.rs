//! JS bindings for `src/features/palette/calculator/arithmetic.ts`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use wasm_bindgen::prelude::*;

pub mod port;
pub mod utf16;

/// `parseArithmetic`.
fn parse_arithmetic_inner(s: String) -> Result<f64, String> {
    let out = port::parse_arithmetic(s)?;
    Ok(out)
}

#[wasm_bindgen(js_name = "parseArithmetic")]
pub fn parse_arithmetic(s: String) -> Result<f64, JsError> {
    parse_arithmetic_inner(s).map_err(|e| JsError::new(&e))
}
