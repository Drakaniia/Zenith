import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pdfTooltipScope, pdfTooltipTarget } from './pdf-tooltips.ts';

// Outside the three registered regions, even inspecting titles/labels is a bug. A fake
// node that throws on inspection keeps this boundary test independent of any DOM shim.
const documentControl = {
  closest() { throw new Error('inspected PDF-authored content'); },
} as unknown as HTMLElement;

test('never examines page content or a control from an unmounted viewer panel', () => {
  const owned = { closest: () => documentControl } as unknown as HTMLElement;
  const panel = { contains: (el: Element) => el === owned } as unknown as HTMLElement;
  const scope = pdfTooltipScope(panel);
  try {
    assert.equal(pdfTooltipTarget(documentControl), null);
  } finally {
    scope.destroy();
  }
  // After teardown, the former scope must not be consulted, even if its node is reused.
  panel.contains = () => { throw new Error('consulted detached panel'); };
  assert.equal(pdfTooltipTarget(owned), null);
});
