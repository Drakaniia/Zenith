// The bundled viewer is an untrusted tab. Exercise the CEF popup and the browser's own
// select behavior, not an HTML menu imitation, a synthetic change event or an IPC shortcut.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import { assertPdfTooltipScope } from "./tooltips.mjs";
import { activeTabId, evalIn, nativeMenuItem, openUrl, pageOf, session, tabSel, ui, waitFor, waitUi } from "../harness.mjs";

const pdfPage = '.pdfViewer .page[data-page-number="1"]';
const select = `document.querySelector('select[aria-label="Zoom level"]')`;
const width = `document.querySelector('${pdfPage}').getBoundingClientRect().width`;
const percent = `parseInt(${select}.selectedOptions[0].textContent, 10)`;

async function exerciseViewer(target, url) {
  const read = (expr) => evalIn(target, expr);
  await waitFor(() => read(`location.protocol === 'zenith:' && location.host === 'pdf' &&
    new URLSearchParams(location.search).get('src') === ${JSON.stringify(url)} &&
    !!document.querySelector('${pdfPage} canvas') && ${select}?.disabled === false`), "disposable PDF rendered in the viewer");
  const bridges = await read(`['__TAURI_INTERNALS__', '__TAURI__', 'ipc', '__ZENITH_BRIDGE__',
    '__zenith_native_send', '__zenith_native_on_msg'].filter(name => name in window)`);
  assert.deepEqual(bridges, [], "viewer must not expose IPC");

  const input = await session(target);
  const point = await read(`(() => {
    const r = document.querySelector('button[title="Pages"], button[aria-label="Pages"]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await input.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await waitFor(() => read(`document.querySelector('#zenith-pdf-tooltip[data-placed][role="tooltip"]')?.textContent === 'Pages'`), "placed Pages tooltip");
  await assertPdfTooltipScope(target);

  // Choose an adjacent numeric preset on the closed select, without mutating its value.
  const initialWidth = await read(width);
  const prior = await read(percent);
  const { preset, down } = await read(`(() => {
    const el = ${select};
    const options = [...el.options];
    const next = options.slice(el.selectedIndex + 1).find(o => !o.disabled);
    const option = next ?? options.slice(0, el.selectedIndex).reverse().find(o => !o.disabled);
    el.focus();
    el.addEventListener('change', e => { window.__e2ePdfPreset = { trusted: e.isTrusted, value: el.value }; }, { capture: true, once: true });
    return { preset: Number(option.value), down: !!next };
  })()`);
  assert.ok(preset > 0 && preset !== prior, `expected a different numeric preset, got ${preset} after ${prior}%`);
  const key = down ? 'ArrowDown' : 'ArrowUp';
  for (const type of ["rawKeyDown", "keyUp"]) {
    const result = await input.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: down ? 40 : 38 });
    if (result.error) throw new Error(result.error.message);
  }
  await waitFor(() => read(`window.__e2ePdfPreset?.trusted && window.__e2ePdfPreset.value === '${preset}' &&
    ${select}.value === '${preset}' && Math.abs(${width} / ${initialWidth} - ${preset} / ${prior}) < 0.1`), "trusted zoom preset change rescaled the PDF");
  console.log(`PDF viewer: tooltip and IPC checks passed; trusted keyboard preset ${prior}% -> ${preset}%`);

  // Observe the host's selection dispatch and its effect; never dispatch the command ourselves.
  await read(`window.addEventListener('zenith-pdf-command', e => { window.__e2ePdfCommand = e.detail; }, { once: true })`);
  await waitFor(() => read(`!!document.querySelector('${pdfPage} canvas')`), 'canvas after keyboard zoom');
  const before = await read(width);
  await nativeMenuItem(`${pdfPage} canvas`, "Zoom in", { target, button: "right" });
  await waitFor(() => read(`window.__e2ePdfCommand === 'zoom-in' && ${width} > ${before}`), "CEF Zoom in command applied to the PDF");
  return `Pages tooltip, no IPC, native Zoom in, keyboard preset ${preset}%`;
}

async function pdfViewerMenus() {
  const previous = await activeTabId();
  const dir = await mkdtemp(join(tmpdir(), "zenith-e2e-pdf-"));
  let id;
  try {
    const file = join(dir, "menu-test.pdf");
    const doc = await PDFDocument.create();
    // Small page: the center of the rendered canvas is visible, with no text/link at the hit point.
    doc.addPage([240, 200]).drawText("Viewer menu test", { x: 16, y: 175, size: 12 });
    await writeFile(file, await doc.save());
    const url = pathToFileURL(file).href;
    await openUrl(url);
    id = await waitFor(async () => {
      const active = await activeTabId();
      return active !== previous && active;
    }, "new PDF tab");
    return await exerciseViewer(await pageOf(id), url);
  } finally {
    try {
      if (id) {
        const row = JSON.stringify(tabSel(id));
        await ui(`document.querySelector(${row})?.querySelector('.close').click()`);
        await waitUi(`!document.querySelector(${row})`, "PDF tab closed");
        if (previous && await activeTabId() !== previous) {
          await ui(`document.querySelector(${JSON.stringify(tabSel(previous))}).click()`);
          await waitFor(async () => await activeTabId() === previous, "original tab active");
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

export const scenarios = [{ name: "pdf-viewer-menus", fn: pdfViewerMenus, limitMs: 150000 }];
