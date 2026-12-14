// Explore mode only: tells the recorder, in words, what the person just did.
// Injected into every page of a `veyr explore` session.
(() => {
  if (globalThis.__veyrActions) return;
  globalThis.__veyrActions = true;

  const SECRET = /pass|secret|token|card|cvv|ssn/i;
  const tidy = (text) =>
    String(text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 50);

  /** The words a person would use for an element: its label, its text, or what kind of thing it is. */
  const nameOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return tidy(aria);
    const labelled = el.getAttribute('aria-labelledby');
    if (labelled) {
      const text = labelled
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ');
      if (tidy(text)) return tidy(text);
    }
    if (el.labels && el.labels.length) return tidy(el.labels[0].textContent);
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      return tidy(el.placeholder || el.name || el.id || el.type || 'field');
    }
    return tidy(el.textContent) || tidy(el.getAttribute('title')) || el.tagName.toLowerCase();
  };

  const report = (text) => {
    try {
      // What the page did before this action belongs to the step before it.
      if (globalThis.__veyrFlush) globalThis.__veyrFlush();
      if (typeof globalThis.__veyrAction === 'function') globalThis.__veyrAction(text);
    } catch {
      /* never get in the way of the page */
    }
  };

  const CLICKABLE =
    'a, button, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], ' +
    'input[type="checkbox"], input[type="radio"], input[type="submit"], input[type="button"]';

  document.addEventListener(
    'click',
    (event) => {
      const el = event.target instanceof Element ? event.target.closest(CLICKABLE) : null;
      if (el) report(`click "${nameOf(el)}"`);
    },
    true
  );

  document.addEventListener(
    'change',
    (event) => {
      const el = event.target;
      if (!(
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
      )) {
        return;
      }
      if (el.type === 'checkbox' || el.type === 'radio') return; // the click was reported
      const secret = el.type === 'password' || SECRET.test(`${el.name} ${el.id} ${el.autocomplete || ''}`);
      const value = secret ? '•••' : tidy(el.value);
      report(`${el instanceof HTMLSelectElement ? 'choose' : 'fill'} "${nameOf(el)}" with "${value}"`);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
      report(`press Enter in "${nameOf(event.target)}"`);
    },
    true
  );
})();
