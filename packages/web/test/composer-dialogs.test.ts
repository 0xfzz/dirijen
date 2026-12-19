import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CatalogProfileDto, CoordParticipantDto, PromptReference, Session } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  buildDelegateSessionCandidates,
  DelegateSessionDialog,
  filterDelegateSessionCandidates,
} from '../src/client/composer/delegate-session-dialog.tsx';
import { filterCatalogProfileEntries, SpawnAgentDialog } from '../src/client/composer/spawn-agent-dialog.tsx';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  const proto = win.HTMLElement.prototype as unknown as {
    open?: boolean;
    showModal?: () => void;
    close?: () => void;
  };
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function showModal(this: HTMLElement) {
      this.setAttribute('open', '');
      (this as unknown as { open: boolean }).open = true;
    };
  }
  if (typeof proto.close !== 'function') {
    proto.close = function close(this: HTMLElement) {
      this.removeAttribute('open');
      (this as unknown as { open: boolean }).open = false;
    };
  }
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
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

function profile(overrides: Partial<CatalogProfileDto>): CatalogProfileDto {
  return {
    id: 'backend-coder',
    title: 'Backend Coder',
    adapterId: 'alpha',
    model: 'coder-model',
    costTier: 'standard',
    capabilities: ['implement', 'tests'],
    goodFor: 'Production TypeScript implementation',
    avoidFor: 'Visual design',
    ready: true,
    source: 'workspace',
    ...overrides,
  };
}

function session(
  id: string,
  title: string,
  updatedAt: number,
  adapterId = 'alpha',
  cwd = '/workspace/repo',
): Session {
  return {
    id,
    adapterId,
    workspaceId: 'ws_main',
    cwd,
    title,
    state: 'idle',
    seen: true,
    createdAt: updatedAt - 100,
    updatedAt,
  } as unknown as Session;
}

function participant(sessionId: string, rootId: string): CoordParticipantDto {
  return {
    id: `p_${sessionId}`,
    address: `agent:p_${sessionId}`,
    rootId,
    parentId: null,
    depth: 1,
    role: 'peer',
    sessionId,
    adapterId: 'alpha',
    model: null,
    state: 'running',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

test('spawn picker filters catalog profiles by id, title, model, capabilities, and goodFor', () => {
  const entries = [
    profile({}),
    profile({ id: 'docs-writer', title: 'Docs Writer', capabilities: ['docs'], goodFor: 'Guides' }),
    profile({ id: 'migration', title: 'Migration', model: 'big-model', goodFor: 'Schema moves' }),
  ];
  assert.equal(filterCatalogProfileEntries(entries, '').length, 3);
  assert.deepEqual(
    filterCatalogProfileEntries(entries, 'backend typescript').map((entry) => entry.id),
    ['backend-coder'],
  );
  assert.deepEqual(
    filterCatalogProfileEntries(entries, 'big-model').map((entry) => entry.id),
    ['migration'],
  );
  assert.deepEqual(
    filterCatalogProfileEntries(entries, 'docs').map((entry) => entry.id),
    ['docs-writer'],
  );
  assert.deepEqual(filterCatalogProfileEntries(entries, 'missing'), []);
});

test('delegate picker derives attached, current, and other-run disabled states', () => {
  const sessions = [
    session('ses_self', 'Current chat', 400),
    session('ses_attached', 'Attached peer', 300),
    session('ses_other', 'Other run session', 200),
    session('ses_free', 'Free session', 100),
  ];
  const participants = [
    participant('ses_self', 'root_here'),
    participant('ses_attached', 'root_here'),
    participant('ses_other', 'root_elsewhere'),
  ];
  const candidates = buildDelegateSessionCandidates({
    sessions,
    participants,
    activeSessionId: 'ses_self',
  });
  assert.deepEqual(
    candidates.map((candidate) => [
      candidate.session.id,
      candidate.current,
      candidate.attached,
      candidate.otherRun,
      candidate.disabled,
      candidate.reason,
    ]),
    [
      ['ses_self', true, false, false, true, 'Current chat'],
      ['ses_attached', false, true, false, false, undefined],
      ['ses_other', false, false, true, true, 'Already part of another run'],
      ['ses_free', false, false, false, false, undefined],
    ],
  );
  assert.deepEqual(
    filterDelegateSessionCandidates(candidates, 'free').map((candidate) => candidate.session.id),
    ['ses_free'],
  );
  assert.deepEqual(
    filterDelegateSessionCandidates(candidates, 'other run').map((candidate) => candidate.session.id),
    ['ses_other'],
  );
  assert.deepEqual(filterDelegateSessionCandidates(candidates, 'nope'), []);
});

test('SpawnAgentDialog emits a direct agent-profile PromptReference and disables unavailable profiles', async () => {
  await withDom(async (win) => {
    const ready = profile({});
    const unavailable = profile({
      id: 'needs-auth',
      ready: false,
      unavailableReason: 'Run login first',
    });
    const refs: PromptReference[] = [];
    const changes: boolean[] = [];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(SpawnAgentDialog, {
            open: true,
            onOpenChange: (open) => changes.push(open),
            client: {
              coordinationCatalog: async () => ({ entries: [ready, unavailable] }),
            },
            cwd: '/workspace/repo',
            onAddReference: (reference) => refs.push(reference),
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      const options = Array.from(
        win.document.querySelectorAll('[data-ui="spawn-agent-option"]'),
      ) as unknown as Array<{
        disabled: boolean;
        textContent: string | null;
        click(): void;
      }>;
      assert.equal(options.length, 2);
      const disabled = options.find((option) => option.textContent?.includes('needs-auth'));
      assert.ok(disabled);
      assert.equal(disabled.disabled, true);
      assert.match(disabled.textContent ?? '', /Run login first/);
      assert.match(disabled.textContent ?? '', /Unavailable/);

      const readyOption = options.find((option) => option.textContent?.includes('backend-coder'));
      assert.ok(readyOption);
      assert.equal(readyOption.disabled, false);
      assert.match(readyOption.textContent ?? '', /standard/);
      assert.match(readyOption.textContent ?? '', /Production TypeScript implementation/);

      await act(async () => {
        readyOption.click();
      });
      assert.equal(refs.length, 1);
      assert.equal(refs[0]?.kind, 'agent-profile');
      assert.equal(refs[0]?.profileId, 'backend-coder');
      assert.equal(refs[0]?.token, '@spawn:backend-coder');
      assert.equal(changes.includes(false), true);
    } finally {
      act(() => root.unmount());
    }
  });
});

test('DelegateSessionDialog disables current/other-run sessions and emits an agent-session reference', async () => {
  await withDom(async (win) => {
    const current = session('ses_self', 'Current chat', 400);
    const attached = session('ses_attached', 'Attached peer', 300);
    const other = session('ses_other', 'Other run session', 200);
    const free = session('ses_free', 'Free session', 100);
    const refs: PromptReference[] = [];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(DelegateSessionDialog, {
            open: true,
            onOpenChange: () => {},
            client: {
              sessions: async () => [current, attached, other, free],
              coordinationParticipants: async () => ({
                participants: [
                  participant('ses_self', 'root_here'),
                  participant('ses_attached', 'root_here'),
                  participant('ses_other', 'root_elsewhere'),
                ],
              }),
            },
            activeSession: current,
            onAddReference: (reference) => refs.push(reference),
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      const options = Array.from(
        win.document.querySelectorAll('[data-ui="delegate-session-option"]'),
      ) as unknown as Array<{
        disabled: boolean;
        textContent: string | null;
        click(): void;
      }>;
      assert.equal(options.length, 4);
      const currentOption = options.find((option) => option.textContent?.includes('Current chat'));
      assert.ok(currentOption);
      assert.equal(currentOption.disabled, true);
      const otherOption = options.find((option) => option.textContent?.includes('Other run session'));
      assert.ok(otherOption);
      assert.equal(otherOption.disabled, true);
      assert.match(otherOption.textContent ?? '', /Other run/);
      const attachedOption = options.find((option) => option.textContent?.includes('Attached peer'));
      assert.ok(attachedOption);
      assert.equal(attachedOption.disabled, false);
      assert.match(attachedOption.textContent ?? '', /Attached/);

      const freeOption = options.find((option) => option.textContent?.includes('Free session'));
      assert.ok(freeOption);
      await act(async () => {
        freeOption.click();
      });
      assert.equal(refs.length, 1);
      assert.equal(refs[0]?.kind, 'agent-session');
      assert.equal(refs[0]?.sessionId, 'ses_free');
      assert.equal(refs[0]?.token, '@agent:Free-session');
    } finally {
      act(() => root.unmount());
    }
  });
});
