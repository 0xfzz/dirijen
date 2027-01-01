/**
 * The in-page assertions `ux-shots.ts` runs on every scene: dangling ARIA,
 * effective hit areas, clipping, overlap, sub-floor text, sideways overflow and
 * duplicated status signals. Evaluated inside Chromium, so it is one string.
 */

export interface CheckIssue {
  readonly kind:
    | 'dangling-aria'
    | 'hit-target'
    | 'hit-overlap'
    | 'hit-clip'
    | 'type-floor'
    | 'page-overflow'
    | 'signal-budget';
  readonly detail: string;
}

const PAGE_CHECK = `(() => {
  const issues = [];
  const minSize = __MIN_SIZE__;
  const coarse = __COARSE__;
  // An open modal is the only thing a person can reach, so it is the only thing checked for hits.
  const modals = document.querySelectorAll('[data-modal-root]');
  const scope = modals.length > 0 ? modals[modals.length - 1] : document;

  // 1. Dangling ARIA references.
  const refAttrs = ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant'];
  for (const el of document.querySelectorAll('[' + refAttrs.join('],[') + ']')) {
    for (const attr of refAttrs) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      // A closed disclosure may point at a region it has not mounted yet.
      if (attr === 'aria-controls' && el.getAttribute('aria-expanded') === 'false') continue;
      for (const id of value.split(/\\s+/).filter(Boolean)) {
        const target = document.getElementById(id);
        if (!target) {
          issues.push({ kind: 'dangling-aria', detail: attr + '="' + id + '" on ' + el.tagName.toLowerCase() + ' (no target)' });
        } else if ((attr === 'aria-labelledby' || attr === 'aria-describedby') && !target.textContent?.trim() && !target.getAttribute('aria-label')) {
          issues.push({ kind: 'dangling-aria', detail: attr + '="' + id + '" points to an empty element' });
        }
      }
    }
  }

  const isVisible = (el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  /** The part of an element's box that its clipping ancestors leave on screen. */
  const onScreen = (el) => {
    const box = el.getBoundingClientRect();
    const seen = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'contents' || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
      const ar = ancestor.getBoundingClientRect();
      seen.left = Math.max(seen.left, ar.left); seen.top = Math.max(seen.top, ar.top);
      seen.right = Math.min(seen.right, ar.right); seen.bottom = Math.min(seen.bottom, ar.bottom);
    }
    return seen;
  };
  const inViewport = (rect) =>
    rect.right > 0 && rect.bottom > 0 && rect.left < window.innerWidth && rect.top < window.innerHeight;

  // 2. Effective hit areas, including absolutely positioned ::before expanders.
  const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="menuitem"], [role="option"]';
  const boxes = [];
  for (const el of scope.querySelectorAll(selector)) {
    if (!isVisible(el)) continue;
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
    if (el.classList.contains('sr-only')) continue;
    // Links and mentions that flow inside a sentence are sized by their text.
    if (getComputedStyle(el).display === 'inline') continue;
    const rect = el.getBoundingClientRect();
    if (!inViewport(rect)) continue;
    // Skip what is scrolled out of its frame or under a sticky bar: its centre cannot be hit.
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (hit === null || !(el.contains(hit) || hit.contains(el) || hit.closest('label')?.control === el)) continue;
    let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom;
    const pseudo = getComputedStyle(el, '::before');
    if (pseudo.content && pseudo.content !== 'none' && pseudo.content !== 'normal' && pseudo.position === 'absolute') {
      const parseInset = (v) => (v === 'auto' || !v ? 0 : Number.parseFloat(v) || 0);
      // Negative insets expand the hit box; positive insets shrink it.
      left = Math.min(left, rect.left + parseInset(pseudo.left));
      top = Math.min(top, rect.top + parseInset(pseudo.top));
      right = Math.max(right, rect.right - parseInset(pseudo.right));
      bottom = Math.max(bottom, rect.bottom - parseInset(pseudo.bottom));
    }
    // A checkbox or radio inside a label is hit through the whole label.
    const label4 = el.closest('label');
    if (label4 !== null) {
      const lr = label4.getBoundingClientRect();
      left = Math.min(left, lr.left); top = Math.min(top, lr.top);
      right = Math.max(right, lr.right); bottom = Math.max(bottom, lr.bottom);
    }
    const width = right - left, height = bottom - top;
    const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) || el.tagName.toLowerCase();
    if (width + 1 < minSize || height + 1 < minSize) {
      issues.push({ kind: 'hit-target', detail: label + ' (' + el.tagName.toLowerCase() + ') ' + Math.round(width) + 'x' + Math.round(height) + ' < ' + minSize });
    }
    // 3. Coarse expanders an ancestor cuts off for good. What a scroller can still
    // bring into view is not cut, so scrolling axes are measured against their content.
    if (coarse && (width > rect.width + 1 || height > rect.height + 1)) {
      let seenLeft = left, seenTop = top, seenRight = right, seenBottom = bottom;
      let cutter = null;
      for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        // A boxless wrapper cannot clip, whatever its overflow says.
        if (style.display === 'contents') continue;
        const scrollsX = /auto|scroll/.test(style.overflowX);
        const scrollsY = /auto|scroll/.test(style.overflowY);
        const clipsX = scrollsX || /hidden|clip/.test(style.overflowX);
        const clipsY = scrollsY || /hidden|clip/.test(style.overflowY);
        if (!clipsX && !clipsY) continue;
        const ar = ancestor.getBoundingClientRect();
        if (clipsX) {
          const from = scrollsX ? ar.left - ancestor.scrollLeft : ar.left;
          const to = scrollsX ? from + ancestor.scrollWidth : ar.right;
          seenLeft = Math.max(seenLeft, from);
          seenRight = Math.min(seenRight, to);
        }
        if (clipsY) {
          const from = scrollsY ? ar.top - ancestor.scrollTop : ar.top;
          const to = scrollsY ? from + ancestor.scrollHeight : ar.bottom;
          seenTop = Math.max(seenTop, from);
          seenBottom = Math.min(seenBottom, to);
        }
        if (cutter === null && (seenRight - seenLeft + 1 < minSize || seenBottom - seenTop + 1 < minSize)) cutter = ancestor;
        // Beyond a scroller, the box moves with the scroll position and says nothing about reach.
        if (cutter !== null || scrollsX || scrollsY) break;
      }
      if (cutter !== null) {
        issues.push({ kind: 'hit-clip', detail: label + ' expander clipped by <' + cutter.tagName.toLowerCase() + '> ' + cutter.className.toString().slice(0, 60) });
      }
    }
    boxes.push({ el, label, rect: onScreen(el) });
  }

  // 4. Controls whose drawn boxes overlap.
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      // A control drawn inside another's box (a clear button in a field) is composition, not collision.
      const within = (x, y) => x.rect.left >= y.rect.left - 1 && x.rect.right <= y.rect.right + 1 && x.rect.top >= y.rect.top - 1 && x.rect.bottom <= y.rect.bottom + 1;
      if (overlapX > 2 && overlapY > 2 && !within(a, b) && !within(b, a)) {
        issues.push({ kind: 'hit-overlap', detail: a.label + ' overlaps ' + b.label + ' by ' + Math.round(overlapX) + 'x' + Math.round(overlapY) });
      }
    }
  }

  // 5. Text below the 11px floor.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const small = new Set();
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null || !node.textContent.trim() || !isVisible(parent)) continue;
    if (parent.closest('.sr-only, svg')) continue;
    const size = Number.parseFloat(getComputedStyle(parent).fontSize);
    if (size < 10.95) small.add(size.toFixed(1) + 'px "' + node.textContent.trim().slice(0, 30) + '"');
  }
  for (const detail of small) issues.push({ kind: 'type-floor', detail });

  // 6. The page itself must not scroll sideways.
  if (document.documentElement.scrollWidth > window.innerWidth + 1) {
    issues.push({ kind: 'page-overflow', detail: document.documentElement.scrollWidth + 'px wide in a ' + window.innerWidth + 'px viewport' });
  }

  // 7. Signal budget: no duplicate visible permission alerts or working pills.
  const alerts = Array.from(document.querySelectorAll('[data-slot="alert"], [role="alert"], [role="status"]'))
    .filter((el) => isVisible(el) && /permission|action needed/i.test(el.textContent || ''));
  if (alerts.length > 1 && !location.pathname.includes('gallery')) {
    issues.push({ kind: 'signal-budget', detail: alerts.length + ' simultaneous permission/attention alerts' });
  }
  const working = Array.from(document.querySelectorAll('[data-ui="working-pill"], [data-ui="header-working"]'))
    .filter((el) => isVisible(el));
  if (working.length > 1 && !location.pathname.includes('gallery')) {
    issues.push({ kind: 'signal-budget', detail: working.length + ' header working indicators' });
  }

  return issues;
})()`;

/** The check for one view: 44px targets on a coarse pointer, 24px otherwise. */
export function pageCheckExpression(coarse: boolean): string {
  return PAGE_CHECK.replace('__MIN_SIZE__', String(coarse ? 44 : 24)).replace('__COARSE__', String(coarse));
}
