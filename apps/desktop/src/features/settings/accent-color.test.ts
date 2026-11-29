import assert from "node:assert/strict";
import { it } from "node:test";
import {
  hexToRgb, hsvToRgb, normalizeHex, recentAccentColors, rgbToHex, rgbToHsv, type Rgb,
} from "./accent-color.ts";

it("normalizes shorthand and full hex with or without a hash", () => {
  for (const raw of ["F0a", "#f0A", "FF00aa", " #FF00AA "]) {
    assert.equal(normalizeHex(raw), "#ff00aa");
  }
});

it("rejects bad digits, lengths, extra hashes and non-hex CSS colors", () => {
  for (const raw of ["", "#", "12", "#abcd", "#12345", "#11223344", "12g", "##abc", "ab c", "red"]) {
    assert.equal(normalizeHex(raw), null, raw);
  }
});

it("converts canonical hex and RGB bytes in channel order with zero padding", () => {
  assert.deepEqual(hexToRgb("#000fa0"), [0, 15, 160]);
  assert.equal(rgbToHex([0, 15, 160]), "#000fa0");
});

it("converts between RGB and HSV in all six hue sectors", () => {
  const samples: [number, Rgb][] = [
    [30, [192, 128, 64]], [90, [128, 192, 64]], [150, [64, 192, 128]],
    [210, [64, 128, 192]], [270, [128, 64, 192]], [330, [192, 64, 128]],
  ];
  for (const [h, rgb] of samples) {
    const hsv = { h, s: 2 / 3, v: 192 / 255 };
    assert.deepEqual(rgbToHsv(rgb, 42), hsv);
    assert.deepEqual(hsvToRgb(hsv), rgb);
  }
});

it("treats 360 degrees as red and rounds fractional channels to bytes", () => {
  assert.deepEqual(hsvToRgb({ h: 360, s: 1, v: 0.5 }), [128, 0, 0]);
  assert.deepEqual(rgbToHsv([255, 0, 0]), { h: 0, s: 1, v: 1 });
});

it("preserves the fallback hue for grays, defaulting to zero", () => {
  for (const value of [0, 128, 255]) {
    const rgb: Rgb = [value, value, value];
    const hsv = { h: 215, s: 0, v: value / 255 };
    assert.deepEqual(rgbToHsv(rgb, 215), hsv);
    assert.deepEqual(hsvToRgb(hsv), rgb);
    assert.equal(rgbToHsv(rgb).h, 0);
  }
});

it("promotes the newest color, filters invalid entries and deduplicates without mutation", () => {
  const stored = Object.freeze([null, "#123", "aBc", 42, "bad!", "112233", "#456"]);
  assert.deepEqual(recentAccentColors(stored, "#AABBCC"), ["#aabbcc", "#112233", "#445566"]);
  assert.deepEqual(recentAccentColors(stored, "invalid"), ["#112233", "#aabbcc", "#445566"]);
});

it("ignores non-array history while still accepting a new selection", () => {
  assert.deepEqual(recentAccentColors("#abc"), []);
  assert.deepEqual(recentAccentColors(null, "000"), ["#000000"]);
});

it("keeps only the eight most recent distinct valid colors", () => {
  const stored = ["000", "000000", "invalid", "111", "222", "333", "444", "555", "666", "777", "888"];
  assert.deepEqual(recentAccentColors(stored, "fff"), [
    "#ffffff", "#000000", "#111111", "#222222", "#333333", "#444444", "#555555", "#666666",
  ]);
});
