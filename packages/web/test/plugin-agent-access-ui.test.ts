/**
 * Settings → Plugins → Agent access: every state is a prop, and the container only
 * offers a mode change the host can serve.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginAgentToolPluginDto } from '@dirijen/web-sdk/contracts';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentAccessView } from '../src/client/plugins/agent-access/agent-access-panel.tsx';

const board: PluginAgentToolPluginDto = {
  id: 'example-board',
  displayName: 'Example Board',
  toolNames: ['task_add'],
  tools: [{ name: 'task_add', description: 'Add a task.', readOnly: false, destructive: false }],
  readOnly: false,
  destructive: false,
  hasGuide: true,
  agent: { claims: ['tasks.board'], useWhen: 'Track tasks.', avoidWhen: 'Your own checklist.' },
  autoMode: 'auto-write',
};
const plain: PluginAgentToolPluginDto = {
  id: 'example-plain',
  displayName: 'Example Plain',
  toolNames: ['status'],
  tools: [{ name: 'status', description: 'Read state.', readOnly: true, destructive: false }],
  readOnly: true,
  destructive: false,
  hasGuide: false,
};

const render = (state: Parameters<typeof AgentAccessView>[0]['state']): string =>
  renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(AgentAccessView, { state, onModeChange: () => undefined }),
    ),
  );

test('a plugin with an agent block shows its job and a mode switch; one without is mention only', () => {
  const html = render({ plugins: [board, plain], loading: false, error: null, busyId: null });
  assert.match(html, /Example Board/);
  assert.match(html, /tasks\.board/);
  assert.match(html, /Track tasks\./);
  assert.match(html, /Not for: Your own checklist\./);
  assert.match(html, /aria-label="Example Board agent access"/);
  assert.match(html, /Auto: read \+ write/);
  assert.doesNotMatch(html, /aria-label="Example Plain agent access"/, 'no switch without an agent block');
  assert.match(html, /Mention only/);
});

test('a refused change shows the host reason, loading shows skeletons, empty explains itself', () => {
  const refused = render({
    plugins: [board],
    loading: false,
    error: "job 'tasks.board' already belongs to Auto plugin other",
    busyId: null,
  });
  assert.match(refused, /data-testid="agent-access-error"/);
  assert.match(refused, /already belongs to Auto plugin other/);

  assert.match(render({ plugins: [], loading: true, error: null, busyId: null }), /Loading agent access/);
  assert.match(
    render({ plugins: [], loading: false, error: null, busyId: null }),
    /No plugins offer tools to agents/,
  );
});

test('the plugin being saved has its switch disabled', () => {
  const html = render({ plugins: [board], loading: false, error: null, busyId: 'example-board' });
  assert.match(html, /disabled/);
});
