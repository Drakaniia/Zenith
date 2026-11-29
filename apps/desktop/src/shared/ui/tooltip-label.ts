// Editable fields, inert subtrees and menus keep their own interactions.
const excluded = '[role="menu"], [inert], input:not([type="button"]):not([type="radio"]):not([type="checkbox"]):not([type="color"]), textarea, [contenteditable]:not([contenteditable="false"])';
const control = 'button, [role="button"], [role="tab"], a[href]';

function iconOnly(el: Element) {
  return el.matches(control) && !el.textContent?.trim();
}

export function tooltipTarget(target: Element): HTMLElement | null {
  if (target.closest(excluded)) return null;
  const el = target.closest('[title], button[aria-label], [role="button"][aria-label], [role="tab"][aria-label], a[aria-label]');
  if (!(el instanceof HTMLElement)) return null;
  return el.hasAttribute('title') || iconOnly(el) ? el : null;
}

/** Mask only the current trigger's title. An empty title also stops the UA inheriting an
 * ancestor's title (e.g. a tab's title over its nested mute button). Keep it masked through
 * Escape/click dismissal until the pointer/focus leaves, then give back the latest value. */
export function watchLabel(el: HTMLElement, changed: (label: string) => void) {
  let title = el.getAttribute('title');
  let ownName = false;
  const observer = new MutationObserver(sync);

  function readAuthorEdits(records: MutationRecord[]) {
    for (const { attributeName } of records) {
      if (attributeName === 'title') title = el.getAttribute('title');
      if (attributeName === 'aria-label') ownName = false;
    }
  }

  function sync(records: MutationRecord[]) {
    readAuthorEdits(records);
    // Don't confuse our writes with a later Svelte update, including title="" / removal.
    observer.disconnect();
    if (title === null) el.removeAttribute('data-zenith-tooltip-title');
    else el.setAttribute('data-zenith-tooltip-title', title);
    if (el.getAttribute('title') !== '') el.setAttribute('title', '');
    if (ownName) el.removeAttribute('aria-label');
    const name = el.getAttribute('aria-label');
    const icon = iconOnly(el);
    const label = title?.trim() || (icon ? name?.trim() : '') || '';
    // A title-only icon button must not lose its accessible name while the title is masked.
    ownName = icon && !!title?.trim() && name === null && !el.hasAttribute('aria-labelledby');
    if (ownName) el.setAttribute('aria-label', title!);
    observer.observe(el, { attributes: true, attributeFilter: ['title', 'aria-label', 'aria-labelledby'] });
    changed(label);
  }

  sync([]);
  return () => {
    readAuthorEdits(observer.takeRecords());
    observer.disconnect();
    el.removeAttribute('data-zenith-tooltip-title');
    if (title === null) el.removeAttribute('title');
    else el.setAttribute('title', title);
    if (ownName) el.removeAttribute('aria-label');
  };
}
