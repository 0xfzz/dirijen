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
import { transcriptBlockTranslator } from '../src/client/display/translators/blocks.tsx';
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
import {
  advanceLiveMessageTracker,
  createLiveMessageTrackerState,
} from '../src/client/thread/transcript/live-messages.ts';
import { TranscriptBusyIndicator } from '../src/client/thread/transcript/view-parts.tsx';
import { CompactionBlockView } from '../src/client/transcript/compaction-block.tsx';
import { BuiltinBlock } from '../src/client/transcript/deferred-block.tsx';
import { DiffBlockView } from '../src/client/transcript/diff-block.tsx';
import { ErrorBlockView } from '../src/client/transcript/error-block.tsx';
import { Markdown } from '../src/client/transcript/markdown.tsx';
import { NoticeBlockView } from '../src/client/transcript/notice-block.tsx';
import { PlanBlockView } from '../src/client/transcript/plan-block.tsx';
import { RetryBlockView } from '../src/client/transcript/retry-block.tsx';
import { SubagentBlockView } from '../src/client/transcript/subagent-block.tsx';
import { TaskBlockView } from '../src/client/transcript/task-block.tsx';
import { TextBlockView } from '../src/client/transcript/text-block.tsx';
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
    'ui-stream-enter',
    'ui-text-shimmer',
    'ui-thinking-breathe',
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
    if (className === 'ui-text-shimmer') {
      assert.match(utility, /color: var\(--muted-foreground\);/, 'shimmer restores legible muted color');
      assert.match(utility, /background-image: none;/, 'shimmer clears gradient when disabled');
    }
  }
  assert.match(globals, /--duration-enter:\s*0ms/);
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
  const activeThinking = renderToStaticMarkup(
    h(ThinkingBlockView, { block: thinking, sessionId: 'ses_motion_thinking_1', activeStreaming: true }),
  );
  assert.match(activeThinking, /data-slot="live-appear"/);
  assert.match(activeThinking, /data-live="true"/);
  assert.match(activeThinking, /ui-live-enter/);
  assert.match(activeThinking, /data-block="thinking"/);
  assert.match(activeThinking, /data-streaming="true"/);
  assert.match(activeThinking, /ui-text-shimmer/);
  assert.match(activeThinking, /ui-thinking-breathe/);
  assert.match(activeThinking, /data-slot="thinking-live-preview"/);
  assert.ok(activeThinking.includes('Thinking…'));

  const settledThinking = renderToStaticMarkup(
    h(ThinkingBlockView, { block: thinking, sessionId: 'ses_motion_thinking_1', activeStreaming: false }),
  );
  assert.equal(settledThinking.includes('ui-live-enter'), false, 'same thinking block does not replay');
  assert.equal(settledThinking.includes('ui-text-shimmer'), false, 'settled thinking omits shimmer');
  assert.equal(settledThinking.includes('ui-thinking-breathe'), false, 'settled thinking omits breathe');
  assert.equal(
    settledThinking.includes('data-slot="thinking-live-preview"'),
    false,
    'settled thinking hides live preview',
  );
  assert.ok(settledThinking.includes('Thought'));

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

test('fluid motion keyframes avoid bounce overshoot and define enter + stream glides', async () => {
  const globals = await readFile(GLOBALS_CSS, 'utf8');
  const pluginTokens = await readFile(PLUGIN_TOKENS_CSS, 'utf8');
  for (const [name, css] of [
    ['globals.css', globals],
    ['plugin-tokens.css', pluginTokens],
  ] as const) {
    const statusSwap = css.match(/@keyframes ui-status-swap \{[\s\S]*?\n\s*\}/)?.[0] ?? '';
    assert.ok(statusSwap !== '', `${name} defines ui-status-swap`);
    assert.equal(statusSwap.includes('scale('), false, `${name} ui-status-swap omits scale pop`);
    const liveEnter = css.match(/@keyframes ui-live-enter \{[\s\S]*?\n\s*\}/)?.[0] ?? '';
    assert.match(
      liveEnter,
      /translate3d\(0,\s*8px,\s*0\)\s*scale\(0\.992\)/,
      `${name} ui-live-enter uses 8px glide + micro scale`,
    );
    const streamEnter = css.match(/@keyframes ui-stream-enter \{[\s\S]*?\n\s*\}/)?.[0] ?? '';
    assert.match(
      streamEnter,
      /translate3d\(0,\s*4px,\s*0\)/,
      `${name} ui-stream-enter uses 4px streaming lift`,
    );
  }
});

test('extended transcript blocks animate only when live and never replay the same appearKey', () => {
  const blocks: ReadonlyArray<{ label: string; render: (live: boolean, appearKey: string) => string }> = [
    {
      label: 'task',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(TaskBlockView, { block: { type: 'task', taskId: 't_ext', status: 'running' }, live, appearKey }),
        ),
    },
    {
      label: 'subagent',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(SubagentBlockView, {
            block: { type: 'subagent', agentId: 'ag_ext', status: 'running' },
            live,
            appearKey,
          }),
        ),
    },
    {
      label: 'plan',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(PlanBlockView, {
            block: { type: 'plan', steps: [{ title: 'Step 1', status: 'pending' }] },
            live,
            appearKey,
          }),
        ),
    },
    {
      label: 'diff',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(DiffBlockView, { block: { type: 'diff', path: 'src/a.ts', change: 'edit' }, live, appearKey }),
        ),
    },
    {
      label: 'error',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(ErrorBlockView, { block: { type: 'error', message: 'boom' }, live, appearKey }),
        ),
    },
    {
      label: 'notice',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(NoticeBlockView, { block: { type: 'notice', level: 'info', message: 'hi' }, live, appearKey }),
        ),
    },
    {
      label: 'retry',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(RetryBlockView, {
            block: { type: 'retry', attempt: 1, reason: 'timeout', willRetry: true },
            live,
            appearKey,
          }),
        ),
    },
    {
      label: 'compaction',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(CompactionBlockView, { block: { type: 'compaction', status: 'completed' }, live, appearKey }),
        ),
    },
    {
      label: 'text',
      render: (live, appearKey) =>
        renderToStaticMarkup(
          h(TextBlockView, { block: { type: 'text', text: 'Hello world' }, live, appearKey }),
        ),
    },
  ];

  for (const entry of blocks) {
    const historyHtml = entry.render(false, `ext-history-${entry.label}`);
    assert.equal(historyHtml.includes('ui-live-enter'), false, `${entry.label} history stays static`);
    const liveKey = `ext-live-${entry.label}`;
    const firstLive = entry.render(true, liveKey);
    assert.match(firstLive, /ui-live-enter/, `${entry.label} live enters once`);
    const replayLive = entry.render(true, liveKey);
    assert.equal(replayLive.includes('ui-live-enter'), false, `${entry.label} never replays same key`);
  }
});

test('transcriptBlockTranslator forwards live, activeStreaming, autoOpenFailed, and appearKey to built-in renderers', async () => {
  // Static markup cannot wait for a renderer that loads on first use.
  await BuiltinBlock.preload();
  const input = {
    id: 'block:thinking',
    domain: 'transcript.block' as const,
    kind: 'thinking',
    surface: 'transcript' as const,
    payload: {
      type: 'thinking',
      text: 'Checking forwarded activeStreaming flag.',
    },
    context: {
      compact: false,
      live: false,
      activeStreaming: true,
      autoOpenFailed: false,
      appearKey: 'msg_1:blk:0',
    },
  };
  const translated = transcriptBlockTranslator.translate(input, () => null);
  if (translated === null) assert.fail('expected translated unit');
  const body = translated.body;
  if (Array.isArray(body) || !('type' in body) || body.type !== 'custom') {
    assert.fail('expected custom display node');
  }
  const html = renderToStaticMarkup(body.render({ input, unit: translated, compact: false }) as never);
  assert.equal(html.includes('ui-live-enter'), false, 'live=false prevents entrance animation');
  assert.match(html, /data-streaming="true"/, 'activeStreaming=true forwarded to ThinkingBlockView');
  assert.match(html, /ui-text-shimmer/);
});

test('LiveAppear animates once when live transitions false -> true for an unseen key', async () => {
  await withDom(async (win) => {
    installMatchMedia(win);
    win.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'on');
    initAnimations();
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);

    await act(async () => {
      root.render(h(LiveAppear, { live: false, appearKey: 'delayed-live-1' }, h('span', null, 'delayed')));
    });
    assert.equal(host.innerHTML.includes('ui-live-enter'), false);

    await act(async () => {
      root.render(h(LiveAppear, { live: true, appearKey: 'delayed-live-1' }, h('span', null, 'delayed')));
      await Promise.resolve();
    });
    assert.match(host.innerHTML, /ui-live-enter/);
    assert.match(host.innerHTML, /data-live="true"/);

    // Remounting with the same seen key never replays.
    await act(async () => {
      root.unmount();
    });
    const replayRoot = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => {
      replayRoot.render(
        h(LiveAppear, { live: true, appearKey: 'delayed-live-1' }, h('span', null, 'delayed')),
      );
    });
    assert.equal(host.innerHTML.includes('ui-live-enter'), false);

    await act(async () => {
      replayRoot.unmount();
    });
    host.remove();
  });
});

test('advanceLiveMessageTracker keeps hydrated history and prepended pages static while marking tail arrivals live', () => {
  const initial = createLiveMessageTrackerState('ses_a');
  const loadingState = advanceLiveMessageTracker(initial, {
    sessionId: 'ses_a',
    loading: true,
    messages: [{ id: 'stale' }],
  });
  assert.equal(loadingState.hydrated, false);
  assert.equal(loadingState.liveIds.size, 0);

  const hydrated = advanceLiveMessageTracker(loadingState, {
    sessionId: 'ses_a',
    loading: false,
    messages: [{ id: 'm10' }, { id: 'm11' }],
  });
  assert.equal(hydrated.hydrated, true);
  assert.equal(hydrated.liveIds.size, 0, 'initial hydrated history stays static');

  // Prepending older history must NOT animate.
  const prepended = advanceLiveMessageTracker(hydrated, {
    sessionId: 'ses_a',
    loading: false,
    messages: [{ id: 'm8' }, { id: 'm9' }, { id: 'm10' }, { id: 'm11' }],
  });
  assert.equal(prepended.liveIds.size, 0, 'prepended older history stays static');

  // Appending a new message at the tail marks it live immediately.
  const appended = advanceLiveMessageTracker(prepended, {
    sessionId: 'ses_a',
    loading: false,
    messages: [{ id: 'm8' }, { id: 'm9' }, { id: 'm10' }, { id: 'm11' }, { id: 'm12' }],
  });
  assert.equal(appended.liveIds.has('m12'), true);
  assert.equal(appended.liveIds.has('m11'), false);

  // Switching sessions resets and seeds a brand-new empty session cleanly.
  const emptySession = advanceLiveMessageTracker(appended, {
    sessionId: 'ses_b',
    loading: false,
    messages: [],
  });
  assert.equal(emptySession.liveIds.size, 0);
  const firstPrompt = advanceLiveMessageTracker(emptySession, {
    sessionId: 'ses_b',
    loading: false,
    messages: [{ id: 'u1' }],
  });
  assert.equal(firstPrompt.liveIds.has('u1'), true);
});

test('streaming Markdown fades in each newly arriving block without replaying earlier blocks', () => {
  const firstHtml = renderToStaticMarkup(
    h(Markdown, { text: 'First paragraph.', live: true, appearKeyPrefix: 'md-stream-test-1' }),
  );
  assert.equal((firstHtml.match(/ui-stream-enter/g) ?? []).length, 1);

  const secondHtml = renderToStaticMarkup(
    h(Markdown, {
      text: 'First paragraph.\n\nSecond paragraph.',
      live: true,
      appearKeyPrefix: 'md-stream-test-1',
    }),
  );
  assert.equal(
    (secondHtml.match(/ui-stream-enter/g) ?? []).length,
    1,
    'only the newly appended block receives ui-stream-enter',
  );
  assert.equal((secondHtml.match(/data-appear-variant="stream"/g) ?? []).length, 2);

  const historyHtml = renderToStaticMarkup(
    h(Markdown, {
      text: 'First paragraph.\n\nSecond paragraph.',
      live: false,
      appearKeyPrefix: 'md-history-test-1',
    }),
  );
  assert.equal(historyHtml.includes('ui-stream-enter'), false, 'history Markdown stays static');

  const busyHtml = renderToStaticMarkup(h(TranscriptBusyIndicator));
  assert.match(busyHtml, /ui-live-enter/);
  assert.match(busyHtml, /ui-text-shimmer/);
  assert.ok(busyHtml.includes('Working…'));
});
