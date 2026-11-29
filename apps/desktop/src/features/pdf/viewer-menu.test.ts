import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPdfCommand, zoomChoice, type PdfCommand } from './viewer-menu.ts';

test('only listed zoom presets or fit may change viewer scale', () => {
  assert.equal(zoomChoice('125'), 1.25);
  assert.equal(zoomChoice('fit'), 'fit');
  for (const invalid of ['current', '', '1e2', '-1', '5000', 'NaN']) assert.equal(zoomChoice(invalid), undefined);
});

test('unknown, inherited, malformed, and ineligible menu requests never run an action', () => {
  let calls = 0;
  const actions = { 'zoom-in': () => { calls++; } } as Record<PdfCommand, () => void>;
  for (const invalid of [undefined, null, {}, 'toString', '__proto__', 'close']) dispatchPdfCommand(invalid, actions, true);
  dispatchPdfCommand('zoom-in', actions, false);
  assert.equal(calls, 0);
  dispatchPdfCommand('zoom-in', actions, true);
  assert.equal(calls, 1);
});
