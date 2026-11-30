// Palette instant answer: malformed input, non-math and non-finite results aren't answers.
import { parseArithmetic } from "./calculator/arithmetic.ts";

/** The value of `input` as arithmetic, or null when it isn't math (or divides by zero). */
export function calc(input: string): number | null {
  const s = input.replace(/\s+/g, "");
  if (!s) return null;
  try {
    const v = parseArithmetic(s);
    // Trim float noise like 0.1 + 0.2 = 0.30000000000000004.
    return Number.isFinite(v) ? Number(v.toPrecision(12)) : null;
  } catch {
    return null;
  }
}
