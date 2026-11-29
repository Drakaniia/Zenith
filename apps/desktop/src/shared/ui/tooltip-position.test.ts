import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlaps, placeTooltip } from './tooltip-position.ts';

const viewport = { w: 360, h: 200 };
const tip = { w: 100, h: 24 };
const anchor = { x: 160, y: 10, w: 40, h: 24 };
const below = { ...tip, x: 130, y: 40 };

test('places a measured label below the anchor and clamps it inside either horizontal edge', () => {
  assert.deepEqual(placeTooltip(anchor, tip, viewport, []), below);
  assert.equal(placeTooltip({ ...anchor, x: 0 }, tip, viewport, [])?.x, 6);
  assert.equal(placeTooltip({ ...anchor, x: 320 }, tip, viewport, [])?.x, 254);
});

test('flips above bottom chrome and beside floating native page bodies', () => {
  assert.equal(placeTooltip({ ...anchor, y: 170 }, tip, viewport, [])?.y, 140);
  const beside = placeTooltip(anchor, tip, viewport, [below]);
  assert.ok(beside && !overlaps(beside, below) && !overlaps(beside, anchor));
});

test('suppresses labels for absent anchors or if all positions would be occluded', () => {
  assert.equal(placeTooltip({ ...anchor, y: -50 }, tip, viewport, []), null);
  assert.equal(placeTooltip({ ...anchor, w: 0 }, tip, viewport, []), null);
  assert.equal(placeTooltip(anchor, tip, viewport, [{ x: 0, y: 0, ...viewport }]), null);
});

test('a shared edge with a native pane does not warrant raising chrome', () => {
  const pane = { x: 230, y: 0, w: 130, h: 200 };
  assert.equal(overlaps(below, pane), false);
  assert.equal(overlaps({ ...below, x: below.x + 1 }, pane), true);
});
