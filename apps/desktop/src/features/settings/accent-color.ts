export interface Hsv {
  h: number; // 0–360 degrees
  s: number; // 0–1
  v: number; // 0–1
}

/** Red, green and blue channels in byte order (0–255 each). */
export type Rgb = [number, number, number];

export function normalizeHex(raw: string): string | null {
  const match = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(raw.trim());
  if (!match) return null;
  const digits = match[1].toLowerCase();
  return "#" + (digits.length === 3 ? digits.replace(/./g, "$&$&") : digits);
}

/** Expects a canonical #rrggbb string. */
export function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

export function rgbToHex(rgb: Rgb): string {
  return "#" + rgb.map(channel => channel.toString(16).padStart(2, "0")).join("");
}

export function rgbToHsv([r, g, b]: Rgb, fallbackHue = 0): Hsv {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const v = max / 255;
  // A gray has no hue of its own; keep the picker's hue until saturation returns.
  if (delta === 0) return { h: fallbackHue, s: 0, v };

  let sector: number;
  if (max === r) sector = (g - b) / delta;
  else if (max === g) sector = (b - r) / delta + 2;
  else sector = (r - g) / delta + 4;
  return { h: (sector < 0 ? sector + 6 : sector) * 60, s: delta / max, v };
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const sector = (h % 360) / 60;
  const chroma = v * s;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const offset = v - chroma;
  const byte = (component: number) => Math.round((component + offset) * 255);

  if (sector < 1) return [byte(chroma), byte(x), byte(0)];
  if (sector < 2) return [byte(x), byte(chroma), byte(0)];
  if (sector < 3) return [byte(0), byte(chroma), byte(x)];
  if (sector < 4) return [byte(0), byte(x), byte(chroma)];
  if (sector < 5) return [byte(x), byte(0), byte(chroma)];
  return [byte(chroma), byte(0), byte(x)];
}

/** Stored colors are already newest first; a new selection takes precedence. */
export function recentAccentColors(colors: unknown, newest?: string): string[] {
  const recent = new Set<string>();
  function add(raw: unknown) {
    if (typeof raw !== "string") return;
    const hex = normalizeHex(raw);
    if (hex) recent.add(hex);
  }

  add(newest);
  if (Array.isArray(colors)) {
    for (const color of colors) {
      add(color);
      if (recent.size === 8) break;
    }
  }
  return [...recent];
}
