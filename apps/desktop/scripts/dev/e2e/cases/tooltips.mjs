// Exercise the delegated chrome listener with an isolated trigger: no changes to the session,
// and no dependence on the current language, active Space or toolbar arrangement.
import assert from 'node:assert/strict';
import { evalIn, ui, waitUi } from '../harness.mjs';

const trigger = `document.querySelector('#tooltip-test-trigger')`;
const tip = `document.querySelector('#zenith-chrome-tooltip[data-placed]')`;
const pointer = (kind) => `${trigger}.dispatchEvent(new PointerEvent('${kind}', {bubbles: true, pointerType: 'mouse'}))`;

async function chromeTooltips() {
  await ui(`(() => {
    const b = document.createElement('button');
    b.id = 'tooltip-test-trigger'; b.title = 'Mute tab';
    b.style.cssText = 'position:fixed;right:0;top:0;width:24px;height:24px;z-index:90';
    document.querySelector('#app').append(b);
  })()`);
  try {
    await ui(pointer('pointerover'));
    await waitUi(`${tip}?.textContent === 'Mute tab'`, 'hover label');
    assert.equal(await ui(`${trigger}.title`), '');
    assert.equal(await ui(`${trigger}.getAttribute('aria-label')`), 'Mute tab');
    await ui(`${trigger}.title = 'Unmute tab'`);
    await waitUi(`${tip}?.textContent === 'Unmute tab'`, 'live title change');
    assert.ok(await ui(`${tip}.getBoundingClientRect().right <= innerWidth`));
    await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitUi(`!${tip}`, 'Escape dismissal');
    assert.equal(await ui(`${trigger}.title`), ''); // No delayed native title after dismissal.
    await ui(pointer('pointerout'));
    assert.equal(await ui(`${trigger}.title`), 'Unmute tab');
    assert.equal(await ui(`${trigger}.getAttribute('aria-label')`), null);

    await ui(`${trigger}.removeAttribute('title'); ${trigger}.setAttribute('aria-label','Press to pin'); ${pointer('pointerover')}`);
    await waitUi(`${tip}?.textContent === 'Press to pin'`, 'aria-only icon button');
    await ui(`${trigger}.remove()`);
    await waitUi(`!${tip}`, 'detached anchor cleanup');
  } finally {
    await ui(`${trigger}?.remove()`);
  }
}

/** The PDF scenario hovers Pages with real pointer input first. Probe the ownership boundary
 * in that same rendered viewer, without editing the PDF or depending on its annotation types. */
export async function assertPdfTooltipScope(target) {
  const result = await evalIn(target, `(async () => {
    const hover = (el, type = 'pointerover') => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
    const probe = document.createElement('div');
    probe.innerHTML = '<a href="#" title="Document link">Link</a><span title="Document text">Text</span><input type="color" title="Document field"><button title="Document button">Button</button>';
    document.querySelector('.pdfViewer .page').append(probe);
    const spinner = document.querySelector('input[aria-label="Page"]');
    const original = spinner.getAttribute('title');
    const zoom = document.querySelector('select[aria-label="Zoom level"]');
    try {
      // Masking is synchronous, before the hover delay. The owned titled select opts in.
      hover(zoom);
      const zoomMasked = zoom.title === '' && zoom.dataset.zenithTooltipTitle === 'Zoom level';
      spinner.title = 'Page number field';
      const untouched = [...probe.children, spinner].every(el => {
        const before = el.title;
        hover(el);
        return el.title === before && !el.hasAttribute('data-zenith-tooltip-title');
      });
      await new Promise(requestAnimationFrame);
      return { zoomMasked, zoomRestored: zoom.title === 'Zoom level', untouched,
        hidden: !document.querySelector('#zenith-pdf-tooltip[data-placed]') };
    } finally {
      hover(spinner, 'pointerout');
      if (original === null) spinner.removeAttribute('title'); else spinner.title = original;
      probe.remove();
    }
  })()`);
  assert.deepEqual(result, { zoomMasked: true, zoomRestored: true, untouched: true, hidden: true });
}

export const scenarios = [{ name: 'chrome-tooltips', fn: chromeTooltips }];
