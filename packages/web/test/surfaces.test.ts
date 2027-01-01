import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequest } from '@dirijen/web-sdk';
import { createClientPluginSdk, createClientRuntime, createMemoryStorage } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AttentionCard } from '../src/client/attention/dispatcher.tsx';
import { SplitViewEmptyState } from '../src/client/components/split-view-empty-state.tsx';
import { ConnectionLostBar } from '../src/client/coordination/team-bar/connection-lost-bar.tsx';
import { DisplayAdapterProvider } from '../src/client/display/target.tsx';
import { GitListStateCard } from '../src/client/git/git-panel-sections.tsx';
import { HarnessesEmptyState } from '../src/client/harnesses/harnesses-empty-state.tsx';
import { PhoneSessionTitle } from '../src/client/shell/phone-session-title.tsx';

function harness() {
  const runtime = createClientRuntime({ storage: createMemoryStorage() });
  const sdk = createClientPluginSdk({
    runtime,
    pluginId: 'web-surface-test',
    capabilities: ['ui:override', 'display:translate'],
  });
  const render = (node: ReactNode): string =>
    renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));
  return { runtime, sdk, render };
}

/** Wrap `id` so that `edits` are merged over the host's props. */
function editing(id: string, edits: Record<string, unknown>) {
  const { runtime, sdk, render } = harness();
  sdk.ui.wrap(id, ({ Original }) => h(Original, edits));
  return { runtime, render };
}

const noop = () => {};

test('an existing target applies edited props to the host component', () => {
  const host = h(SplitViewEmptyState, { onShowSlots: noop });
  const { runtime, render } = editing('pane.splitEmpty', { onCreateSplitView: noop });
  try {
    assert.doesNotMatch(renderToStaticMarkup(host), /Create split view/);
    assert.match(render(host), /Create split view/);
  } finally {
    runtime.dispose();
  }
});

test('shell, thread, git and harness regions apply edited props', () => {
  const cases = [
    {
      id: 'shell.phoneTitle',
      node: h(PhoneSessionTitle, {
        session: { id: 's', adapterId: 'demo', cwd: '/workspace' } as never,
        title: 'host title',
        onRenameOpenChange: noop,
        gitContext: null,
      }),
      edits: { title: 'plugin title' },
      expected: /plugin title/,
    },
    {
      id: 'git.listState',
      node: h(GitListStateCard, {
        compact: false,
        state: 'loading',
        hasCommits: false,
        onBrowseCommits: noop,
        onRetry: noop,
      }),
      edits: { compact: true },
      expected: /flex flex-1 flex-col/,
    },
    {
      id: 'harnesses.empty',
      node: h(HarnessesEmptyState, { error: null, onOpenInstall: noop }),
      edits: { error: 'control plane is unavailable (503)' },
      expected: /data-slot="empty-state"/,
    },
  ];
  for (const { id, node, edits, expected } of cases) {
    const { runtime, render } = editing(id, edits);
    try {
      const before = renderToStaticMarkup(node);
      const after = render(node);
      assert.notEqual(after, before, id);
      assert.match(after, expected, id);
    } finally {
      runtime.dispose();
    }
  }
});

test('a region with no props can still be replaced', () => {
  const { runtime, sdk, render } = harness();
  try {
    sdk.ui.replace('thread.connectionLost', () => h('p', null, 'offline, says the plugin'));
    assert.equal(render(h(ConnectionLostBar)), '<p>offline, says the plugin</p>');
  } finally {
    runtime.dispose();
  }
});

test('display translators replace ordinary attention cards but never approval prompts', () => {
  const { runtime, sdk, render } = harness();
  const card = (kind: AttentionRequest['kind']) =>
    h(
      DisplayAdapterProvider,
      { adapter: sdk.display.adapter },
      h(AttentionCard, {
        request: { id: kind, sessionId: 's', kind, title: 'host prompt', createdAt: 0 } as never,
        capabilities: undefined,
        answer: noop,
        busy: false,
      }),
    );
  try {
    sdk.display.registerTranslator({
      id: 'web-surface-test:cards',
      pluginId: 'web-surface-test',
      priority: 10,
      domains: ['attention.request'],
      translate: (input) => ({
        id: input.id,
        sourcePluginId: 'web-surface-test',
        body: { type: 'custom', render: () => h('p', null, 'plugin card') },
      }),
    });
    assert.match(render(card('question')), /plugin card/);
    for (const kind of ['permission', 'trust', 'auth'] as const) {
      assert.doesNotMatch(render(card(kind)), /plugin card/, kind);
    }
  } finally {
    runtime.dispose();
  }
});
