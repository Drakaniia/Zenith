//! Evaluate Zenith's whitespace-stripped palette arithmetic grammar. Keeping operations
//! on explicit stacks avoids recursive Wasm calls on unfinished or deeply nested input.
#![forbid(unsafe_code)]

type Parsed<T> = Result<T, &'static str>;

// Exponentiation of non-integers is implementation-approximated in ECMAScript.
// Use the same engine's Math.pow for the Wasm binding, not a different libm.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = Math, js_name = pow)]
    fn power(a: f64, b: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn power(a: f64, b: f64) -> f64 {
    if a.abs() == 1.0 && !b.is_finite() {
        f64::NAN
    } else {
        a.powf(b)
    }
}

fn precedence(op: u8) -> u8 {
    match op {
        b'+' | b'-' => 1,
        b'*' | b'/' | b'%' => 2,
        b'~' => 3, // unary minus
        b'^' => 4,
        _ => 0,
    }
}

#[derive(Default)]
struct Parser {
    ops: Vec<u8>,
    values: Vec<f64>,
    has_binary: bool,
}

impl Parser {
    fn reduce(&mut self, op: u8) -> Parsed<()> {
        let b = self.values.pop().ok_or("expected a number")?;
        let v = if op == b'~' {
            -b
        } else {
            let a = self.values.pop().ok_or("expected a number")?;
            match op {
                b'+' => a + b,
                b'-' => a - b,
                b'*' => a * b,
                b'/' | b'%' if b == 0.0 => return Err("division by zero"),
                b'/' => a / b,
                b'%' => a % b,
                b'^' => power(a, b),
                _ => return Err("missing )"),
            }
        };
        self.values.push(v);
        Ok(())
    }

    fn parse(mut self, s: &str) -> Parsed<f64> {
        let bytes = s.as_bytes();
        let mut i = 0;
        let mut operand = true;
        loop {
            let ch = bytes.get(i).copied();
            if operand {
                match ch {
                    Some(b'-') => self.ops.push(b'~'),
                    Some(b'+') => (),
                    Some(b'(') => self.ops.push(b'('),
                    Some(b'0'..=b'9' | b'.') => {
                        let start = i;
                        while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                            i += 1;
                        }
                        if bytes.get(i) == Some(&b'.') {
                            i += 1;
                            while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                                i += 1;
                            }
                        }
                        self.values.push(
                            s[start..i]
                                .parse::<f64>()
                                .map_err(|_| "expected a number")?,
                        );
                        operand = false;
                        continue;
                    }
                    _ => return Err("expected a number"),
                }
            } else if let Some(op @ (b'+' | b'-' | b'*' | b'/' | b'%' | b'^')) = ch {
                // Powers associate right; all binary operators bind below an incoming
                // unary sign (2^-2), but power binds above an already pending sign (-2^2).
                while let Some(&top) = self.ops.last() {
                    if precedence(top) < precedence(op) || (op == b'^' && top == b'^') {
                        break;
                    }
                    self.ops.pop();
                    self.reduce(top)?;
                }
                self.ops.push(op);
                self.has_binary = true;
                operand = true;
            } else {
                // The recursive grammar returns its partial value before testing the
                // delimiter: e.g. 1/0junk still throws, whereas 1+2junk yields NaN.
                loop {
                    match self.ops.pop() {
                        Some(b'(') if ch == Some(b')') => break,
                        Some(b'(') => return Err("missing )"),
                        Some(top) => self.reduce(top)?,
                        None if ch.is_none() && self.has_binary => {
                            return self.values.pop().ok_or("expected a number");
                        }
                        None => return Ok(f64::NAN),
                    }
                }
            }
            i += 1;
        }
    }
}

/// Parse a palette expression after the caller strips whitespace.
pub fn parse_arithmetic(s: String) -> Result<f64, String> {
    Parser::default().parse(&s).map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Parsed<f64> {
        Parser::default().parse(s)
    }

    #[test]
    fn numbers_precedence_and_associativity() {
        for (s, n) in [
            ("(4.+.5)*2", 9.),
            ("8/2*3-4%3", 11.),
            ("8-3-2", 3.),
            ("-2^2", -4.),
            ("(-2)^2", 4.),
            ("2^-2^2", 0.0625),
            ("2^3^2", 512.),
            ("1--.5", 1.5),
            ("1/3", 1. / 3.),
            ("10^400", f64::INFINITY),
        ] {
            assert_eq!(parse(s), Ok(n), "{s}");
        }
        assert!(parse("0/-3").unwrap().is_sign_negative());
    }

    #[test]
    fn errors_are_distinct_from_trailing_text_or_non_arithmetic() {
        for s in ["2", "-3", "(42)", "1+2)", "1e3+2", "2+3x", "(-1)^.5"] {
            assert!(parse(s).unwrap().is_nan(), "{s}");
        }
        for (s, err) in [
            ("", "expected a number"),
            ("3+.", "expected a number"),
            ("docs.example", "expected a number"),
            ("1/(-0)", "division by zero"),
            ("1%0x", "division by zero"),
            ("(1x", "missing )"),
            ("(1+2", "missing )"),
        ] {
            assert_eq!(parse(s), Err(err), "{s}");
        }
        assert_eq!(parse("１１+２"), Err("expected a number"));
        assert_eq!(parse(&"(".repeat(50_000)), Err("expected a number"));
    }
}
