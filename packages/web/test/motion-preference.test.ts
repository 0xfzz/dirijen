import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Block } from '@dirijen/web-sdk';
import { AnimatedCollapsibleContent, Collapsible, LiveAppear } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ANIMATIONS_ATTRIBUTE,
  ANIMATIONS_STORAGE_KEY,
  animationsAttributeValue,
  animationsEnabledFromStored,
  effectiveAnimationsEnabled,
  parseStoredAnimationsPreference,
} from '../src/client/lib/motion-preference.ts';
import {
  animationsEnabled,
  initAnimations,
  motionAllowed,
  setAnimationsEnabled,
  useAnimationsEnabled,
} from '../src/client/theme/animations.ts';
import { ThinkingBlockView } from '../src/client/transcript/thinking-block.tsx';
import { ToolCallBlockView } from '../src/client/transcript/tool-call-block.tsx';

const HERE = new URL('.', import.meta.url).pathname;
const GLOBALS_CSS = join(HERE, '..', 'src', 'client', 'styles', 'globals.css');
const PLUGIN_TOKENS_CSS = join(HERE, '..', '..', 'web-sdk', 'src', 'ui', 'styles', 'plugin-tokens.css');
const PREPAINT_SCRIPT = join(HERE, '..', 'src', 'client', 'theme', 'prepaint.js');

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'localStorage'
  | 'MutationObserver'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
  | 'IS_REACT_ACT_ENVIRONMENT';

const GLOBAL_KEYS: readonly WindowKey[] = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'MutationObserver',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
];

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    MutationObserver: win.MutationObserver,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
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

function installMatchMedia(
  win: Window,
  initial: { readonly reducedMotion?: boolean } = {},
): { readonly listeners: Set<() => void>; setReducedMotion(value: boolean): void } {
  let reduced = initial.reducedMotion ?? false;
  const listeners = new Set<() => void>();
  const reducedQuery = {
    get matches() {
      return reduced;
    },
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(win, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      if (query === '(prefers-reduced-motion: reduce)') return reducedQuery;
      return {
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    },
  });
  return {
    listeners,
    setReducedMotion(value: boolean) {
      reduced = value;
      for (const listener of [...listeners]) listener();
    },
  };
}

function MotionPreferenceProbe() {
  const enabled = useAnimationsEnabled();
  return h('span', { 'data-animations-enabled': String(enabled) }, 'probe');
}

function MotionArrival({ appearKey }: { appearKey: string }) {
  return h(LiveAppear, { live: true, appearKey }, h('span', { 'data-testid': appearKey }, 'content'));
}

function DisclosureHarness({ open }: { open: boolean }) {
  return h(Collapsible, { open }, h(AnimatedCollapsibleContent, null, h('span', null, 'disclosed')));
}

test('animation preference helpers default on and always defer to reduced motion', () => {
  assert.equal(ANIMATIONS_STORAGE_KEY, 'dirijen-web:animations');
  assert.equal(ANIMATIONS_ATTRIBUTE, 'data-animations');
  assert.equal(parseStoredAnimationsPreference(null), 'on');
  assert.equal(parseStoredAnimationsPreference('on'), 'on');
  assert.equal(parseStoredAnimationsPreference('off'), 'off');
  assert.equal(parseStoredAnimationsPreference('garbage'), 'on');
  assert.equal(animationsEnabledFromStored(null), true);
  assert.equal(animationsEnabledFromStored('off'), false);
  assert.equal(animationsAttributeValue(true), 'on');
  assert.equal(animationsAttributeValue(false), 'off');
  assert.equal(effectiveAnimationsEnabled(true, false), true);
  assert.equal(effectiveAnimationsEnabled(true, true), false);
  assert.equal(effectiveAnimationsEnabled(false, false), false);
});

test('pre-paint script hydrates the stored animation setting onto <html>', async () => {
  const script = await readFile(PREPAINT_SCRIPT, 'utf8');
  assert.match(script, /dirijen-web:animations/);
  assert.match(script, /data-animations/);
  const run = (stored: string | null): { dark: boolean; animations: string | null } => {
    const win = new Window({ url: 'http://example.com/' });
    installMatchMedia(win, { reducedMotion: true });
    win.localStorage.setItem('dirijen-web:theme', 'light');
    if (stored !== null) win.localStorage.setItem(ANIMATIONS_STORAGE_KEY, stored);
    new Function('window', 'document', 'localStorage', script)(win, win.document, win.localStorage);
    const result = {
      dark: win.document.documentElement.classList.contains('dark'),
      animations: win.document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE),
    };
    void win.close();
    return result;
  };
  assert.deepEqual(run(null), { dark: false, animations: 'on' });
  assert.deepEqual(run('off'), { dark: false, animations: 'off' });
  assert.deepEqual(run('on'), { dark: false, animations: 'on' });
});

test('animation setting persists, updates the html attribute, and notifies hooks reactively', async () => {
  await withDom(async (win) => {
    installMatchMedia(win);
    win.localStorage.removeItem(ANIMATIONS_STORAGE_KEY);
    initAnimations();
    assert.equal(win.document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE), 'on');
    assert.equal(animationsEnabled(), true);
    assert.equal(motionAllowed(), true);

    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => {
      root.render(h(MotionPreferenceProbe));
    });
    assert.match(host.innerHTML, /data-animations-enabled="true"/);

    await act(async () => {
      setAnimationsEnabled(false);
      await Promise.resolve();
    });
    assert.equal(win.localStorage.getItem(ANIMATIONS_STORAGE_KEY), 'off');
    assert.equal(win.document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE), 'off');
    assert.equal(animationsEnabled(), false);
    assert.equal(motionAllowed(), false);
    assert.match(host.innerHTML, /data-animations-enabled="false"/);

    // Reload simulation: a fresh init reads the persisted value again.
    initAnimations();
    assert.equal(animationsEnabled(), false);
    assert.equal(win.document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE), 'off');

    await act(async () => {
      setAnimationsEnabled(true);
      await Promise.resolve();
    });
    assert.equal(win.localStorage.getItem(ANIMATIONS_STORAGE_KEY), 'on');
    assert.equal(win.document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE), 'on');
    assert.equal(motionAllowed(), true);
    assert.match(host.innerHTML, /data-animations-enabled="true"/);

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});

test('LiveAppear omits motion when disabled, never replays after re-enable, and respects reduced motion', async () => {
  await withDom(async (win) => {
    const media = installMatchMedia(win);
    win.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'on');
    initAnimations();
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);

    await act(async () => {
      root.render(h(MotionArrival, { appearKey: 'motion-client-1' }));
    });
    assert.match(host.innerHTML, /ui-live-enter/);
    assert.match(host.innerHTML, /data-live="true"/);
    assert.ok(host.textContent?.includes('content'));

    await act(async () => {
      setAnimationsEnabled(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(host.innerHTML.includes('ui-live-enter'), false);
    assert.ok(host.textContent?.includes('content'), 'content stays visible when motion is disabled');

    await act(async () => {
      setAnimationsEnabled(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(host.innerHTML.includes('ui-live-enter'), false, 'old arrivals do not replay on re-enable');

    await act(async () => {
      root.render(h(MotionArrival, { appearKey: 'motion-client-2' }));
    });
    assert.match(host.innerHTML, /ui-live-enter/, 'new arrivals animate after re-enable');

    await act(async () => {
      root.unmount();
    });

    // OS reduced-motion always wins even while the user setting is on.
    media.setReducedMotion(true);
    assert.equal(motionAllowed(), false);
    const reducedRoot = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => {
      reducedRoot.render(h(MotionArrival, { appearKey: 'motion-client-reduced' }));
    });
    assert.equal(host.innerHTML.includes('ui-live-enter'), false);
    assert.ok(host.textContent?.includes('content'));
    await act(async () => {
      reducedRoot.unmount();
    });
    host.remove();
  });
});

test('AnimatedCollapsibleContent unmounts immediately when animations are disabled', async () => {
  await withDom(async (win) => {
    installMatchMedia(win);
    win.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'off');
    initAnimations();
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => {
      root.render(h(DisclosureHarness, { open: true }));
    });
    assert.ok(host.textContent?.includes('disclosed'));
    await act(async () => {
      root.render(h(DisclosureHarness, { open: false }));
    });
    assert.equal(host.textContent?.includes('disclosed'), false);
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});

test('host and plugin stylesheets gate all motion for the user setting and reduced motion', async () => {
  const globals = await readFile(GLOBALS_CSS, 'utf8');
  const pluginTokens = await readFile(PLUGIN_TOKENS_CSS, 'utf8');

  assert.match(
    globals,
    /@media \(prefers-reduced-motion: reduce\)/,
    'globals.css keeps reduced-motion media',
  );
  assert.match(globals, /html\[data-animations="off"\]/, 'globals.css gates the persisted setting');
  assert.match(globals, /animation: none !important;/, 'globals.css disables animations');
  assert.match(globals, /transition: none !important;/, 'globals.css disables transitions');
  const motionClasses = [
    'ui-collapsible-animated',
    'ui-live-enter',
    'ui-status-swap',
    'ui-progress-sheen',
    'ui-media-fade',
  ] as const;
  for (const className of motionClasses) {
    assert.match(
      globals,
      new RegExp(`html\\[data-animations="off"\\] \\.${className}`),
      `globals.css gates .${className}`,
    );
    const utility = pluginTokens.match(new RegExp(`@utility ${className} \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
    assert.ok(utility !== '', `plugin-tokens.css declares .${className}`);
    assert.match(utility, /@media \(prefers-reduced-motion: reduce\)/, `${className} keeps reduced motion`);
    assert.match(utility, /html\[data-animations="off"\] &/, `${className} gates the persisted setting`);
    assert.match(
      utility,
      className === 'ui-media-fade' ? /transition: none;/ : /animation: none;/,
      `${className} disables its motion`,
    );
  }
  assert.match(pluginTokens, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(globals, /--duration-normal:\s*0ms/);
  assert.match(globals, /--duration-ambient:\s*0ms/);
});

test('completed tool calls and thinking blocks animate on first appearance only', () => {
  const tool: Extract<Block, { type: 'tool_call' }> = {
    type: 'tool_call',
    id: 'tc_motion_appearance_1',
    name: 'Bash',
    status: 'ok',
    title: 'echo hi',
    input: { command: 'echo hi' },
  };
  const firstTool = renderToStaticMarkup(h(ToolCallBlockView, { block: tool }));
  assert.match(firstTool, /data-slot="live-appear"/);
  assert.match(firstTool, /data-live="true"/);
  assert.match(firstTool, /ui-live-enter/);
  const replayedTool = renderToStaticMarkup(h(ToolCallBlockView, { block: tool }));
  assert.equal(replayedTool.includes('ui-live-enter'), false, 'same tool id does not replay');

  const thinking: Extract<Block, { type: 'thinking' }> = {
    type: 'thinking',
    text: 'Mapping the remaining transcript states…',
  };
  const firstThinking = renderToStaticMarkup(
    h(ThinkingBlockView, { block: thinking, sessionId: 'ses_motion_thinking_1' }),
  );
  assert.match(firstThinking, /data-slot="live-appear"/);
  assert.match(firstThinking, /data-live="true"/);
  assert.match(firstThinking, /ui-live-enter/);
  assert.match(firstThinking, /data-block="thinking"/);
  assert.ok(firstThinking.includes('Thinking'));

  const replayedThinking = renderToStaticMarkup(
    h(ThinkingBlockView, { block: thinking, sessionId: 'ses_motion_thinking_1' }),
  );
  assert.equal(replayedThinking.includes('ui-live-enter'), false, 'same thinking block does not replay');

  const anotherThinking = renderToStaticMarkup(
    h(ThinkingBlockView, {
      block: { type: 'thinking', text: 'A different block of reasoning.' },
      sessionId: 'ses_motion_thinking_2',
    }),
  );
  assert.match(anotherThinking, /ui-live-enter/);
});

test('disclosure stays static on initial open and classes remain present for CSS gating', () => {
  const openHtml = renderToStaticMarkup(
    h(Collapsible, { defaultOpen: true }, h(AnimatedCollapsibleContent, null, 'body')),
  );
  assert.match(openHtml, /ui-collapsible-animated/);
  assert.match(openHtml, /data-state="open"/);
  assert.equal(openHtml.includes('data-entering'), false);
});
