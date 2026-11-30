/** Evaluate a whitespace-stripped palette expression. Syntax and zero-divisor errors
 * propagate to calc; a partial expression or bare number has no arithmetic result. */
export function parseArithmetic(s: string): number {
  let i = 0;
  let ops = 0;

  // expr := term (('+' | '-') term)*
  function expr(): number {
    let v = term();
    while (s[i] === "+" || s[i] === "-") {
      const op = s[i++];
      ops++;
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  // term := unary (('*' | '/' | '%') unary)*
  function term(): number {
    let v = unary();
    while (s[i] === "*" || s[i] === "/" || s[i] === "%") {
      const op = s[i++];
      ops++;
      const r = unary();
      if (op !== "*" && r === 0) throw new Error("division by zero");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  // unary := ('-' | '+') unary | power   (so -2^2 is -(2^2), as in maths)
  function unary(): number {
    if (s[i] === "-") return i++, -unary();
    if (s[i] === "+") return i++, unary();
    return power();
  }
  // power := primary ('^' unary)?   (right-associative)
  function power(): number {
    const base = primary();
    if (s[i] !== "^") return base;
    i++;
    ops++;
    return base ** unary();
  }
  // primary := number | '(' expr ')'
  function primary(): number {
    if (s[i] === "(") {
      i++;
      const v = expr();
      if (s[i++] !== ")") throw new Error("missing )");
      return v;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) throw new Error("expected a number");
    i += m[0].length;
    return Number(m[0]);
  }

  const v = expr();
  return i === s.length && ops > 0 ? v : NaN;
}
