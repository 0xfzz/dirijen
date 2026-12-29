/**
 * Action locations a plugin can fill without a core edit (plan T-06, gap G-04):
 * `transcript.message.actions` on every message row and `files.row.menu` on every file row.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import type { FilesApi } from '@dirijen/web-sdk/client';
import { getDefaultClientRuntime } from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileBrowser } from '../src/client/files/file-browser.tsx';
import { AppProvider } from '../src/client/hooks/app-context.tsx';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import { MessageRow } from '../src/client/thread/transcript-message-row.tsx';
import { withDom } from './dom-host.ts';

const quietHub: EventHub = {
  subscribe: () => () => {},
  observeStatus: () => () => {},
  status: () => ({ connected: true, error: null, lastSeq: 0 }),
  recent: () => [],
  close: () => {},
};

const contribute = (location: string, label: string) =>
  getDefaultClientRuntime().actions.register(
    { id: `probe-${location}`, location, commandId: 'probe.noop', label },
    { pluginId: 'probe-actions', layer: 'user' },
  );

const assistantMessage = (role: 'assistant' | 'user'): Message =>
  ({
    id: 'msg_probe',
    sessionId: 'ses_probe',
    seq: 1,
    at: 1_700_000_000_000,
    role,
    blocks: [{ type: 'text', text: 'hello there' }],
  }) as Message;

const renderRow = (role: 'assistant' | 'user'): string =>
  renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(MessageRow, { message: assistantMessage(role) }),
    ),
  );

test('a plugin action appears on assistant and user messages, and is gone once disposed', () => {
  const dispose = contribute('transcript.message.actions', 'Bookmark message');
  try {
    for (const role of ['assistant', 'user'] as const) {
      const html = renderRow(role);
      assert.match(html, /data-action-bar="transcript\.message\.actions"/, role);
      assert.match(html, /Bookmark message/, role);
    }
  } finally {
    dispose();
  }
  assert.doesNotMatch(renderRow('assistant'), /transcript\.message\.actions/);
});

test('a plugin action appears on each file row', async () => {
  const filesApi = {
    sessionFilesList: async () => ({
      kind: 'directory' as const,
      path: '',
      truncated: false,
      total: 1,
      entries: [{ name: 'notes.md', path: 'notes.md', kind: 'file' as const, size: 12 }],
    }),
    sessionFilesSearch: async () => ({ matches: [], truncated: false }),
  } as unknown as FilesApi;
  const dispose = contribute('files.row.menu', 'Pin file');
  try {
    await withDom(async (win) => {
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      await act(async () => {
        root.render(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              AppProvider as unknown as React.ComponentType<{
                services: { client: never; events: EventHub };
                children?: React.ReactNode;
              }>,
              { services: { client: filesApi as never, events: quietHub } },
              React.createElement(FileBrowser, {
                sessionId: 'ses_probe',
                root: '/workspace',
                selectedPath: null,
                path: '',
                onPathChange: () => undefined,
                hidden: false,
                onHiddenChange: () => undefined,
                query: '',
                onQueryChange: () => undefined,
                onOpenFile: () => undefined,
                filesApi,
              }),
            ),
          ),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.match(host.innerHTML, /data-action-bar="files\.row\.menu"/);
      assert.match(host.innerHTML, /Pin file/);
      await act(async () => root.unmount());
    });
  } finally {
    dispose();
  }
});
