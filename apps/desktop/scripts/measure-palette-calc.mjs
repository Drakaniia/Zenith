// Replay what the address bar passes to its instant calculator on each keystroke.
// Synthetic only. No Svelte, IPC, native module, or personal browsing data.
import { calc } from '../src/features/palette/calc.ts';

const entries = [
  'weekly planning notes', 'https://docs.example.org/guide', 'weather in Lyon',
  'café opening hours', '2026 calendar', 'release-4.2', 'rust async examples',
  'example.org/a+b', '15 EUR to GBP', 'map of 東京',
  '19.95 * 3', '(48 + 27) / 5', '2^3^2', '10 % 3', '-2^2', '.5 + .125',
  '1 / 0', '0.1 + 0.2', '1.025e3 - 50', '2 * (7 - 4)',
];
const prefixes = entries.flatMap(entry => Array.from(entry, (_, i) => entry.slice(0, i + 1)));
let answers = 0;
let sum = 0;
for (let session = 0; session < 500; session++) {
  for (const input of prefixes) {
    const value = calc(input);
    if (value !== null) { answers++; sum += value; }
  }
}
console.log(`palette calc: ${500 * prefixes.length} keystrokes, ${answers} answers, checksum ${sum}`);
