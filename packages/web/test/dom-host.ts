/**
 * Shared happy-dom host for client rendering tests: installs the browser globals React needs,
 * runs `fn`, and always restores the previous globals.
 */

import { Window } from 'happy-dom';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'SVGElement',
  'Event',
  'MouseEvent',
  'KeyboardEvent',
  'PointerEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'ResizeObserver',
] as const;

export async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    SVGElement: win.SVGElement,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    ResizeObserver: win.ResizeObserver,
  });
  if (typeof win.matchMedia !== 'function') {
    Object.assign(win, {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }),
    });
  }
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}
