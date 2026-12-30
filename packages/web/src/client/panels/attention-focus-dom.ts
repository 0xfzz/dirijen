/**
 * Browser implementation of the attention-focus document port.
 *
 * Isolates the global `document` lookup from the pure selector/focus logic in
 * `attention-focus.ts` so non-DOM renderers and tests can inject a fake port.
 */
import type { AttentionFocusDocument } from './attention-focus.ts';

export function browserAttentionDocument(): AttentionFocusDocument | null {
  if (typeof document === 'undefined') return null;
  return {
    querySelector(selector) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) return null;
      return {
        scrollIntoView: (options) => element.scrollIntoView(options),
        focus: (options) => element.focus(options),
        querySelector: (childSelector) => {
          const child = element.querySelector<HTMLElement>(childSelector);
          return child === null ? null : { focus: (options) => child.focus(options) };
        },
      };
    },
  };
}
