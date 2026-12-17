/**
 * `useComposerSubmit` rollback + correlation-id contract:
 *
 *  - every submission carries a fresh `clientRequestId` in the prompt body
 *    AND hands the same id to the optimistic launcher, so the live fold can
 *    reconcile the local bubble whatever the server does to the text;
 *  - a failed submission restores the COMPLETE pre-submit draft snapshot
 *    (raw user text, references, ready attachments + draft keys), including
 *    attachment-only drafts whose text is empty.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PromptBody, PromptReference, Session, UploadedAttachment } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { DraftAttachment } from '../src/client/composer/use-attachment-drafts.ts';
import { type ComposerDraftSnapshot, useComposerSubmit } from '../src/client/composer/use-composer-submit.ts';

const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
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

const SESSION_REF: PromptReference = {
  id: 'ref_session_42',
  kind: 'session',
  name: 'Fix the auth bug',
  detail: 'ses_42',
  token: '@session:Fix-the-auth-bug',
  path: 'ses_42',
  serialized: '@session:Fix-the-auth-bug',
  sessionId: 'ses_42',
  adapterId: 'beta',
};

function readyAttachment(key: string, name: string): DraftAttachment & { uploaded: UploadedAttachment } {
  return {
    key,
    name,
    mediaType: 'text/plain',
    size: 12,
    uploaded: {
      id: `att_${key}`,
      name,
      mediaType: 'text/plain',
      size: 12,
      uri: `file:///workspace/${name}`,
      previewUrl: `/api/attachments/${key}/preview`,
    },
    uploading: false,
  };
}

interface SubmitCapture {
  bodies: PromptBody[];
  optimisticArgs: Array<{
    sessionId: string;
    text: string;
    attachments: Array<{ id: string; name: string; mediaType: string }>;
    clientRequestId: string;
  }>;
  discards: number;
  clearedReferences: number;
  consumedKeys: Array<ReadonlySet<string>>;
  clearedAfterSubmit: string[];
  restoredDrafts: ComposerDraftSnapshot[];
  restoredTexts: string[];
  renamedTitles: string[];
  promptImpl: (
    body: PromptBody,
  ) => Promise<{ sessionId: string; turnId: string; accepted: true; state: 'working' }>;
}

function makeCapture(promptImpl: SubmitCapture['promptImpl']): {
  capture: SubmitCapture;
  client: Parameters<typeof useComposerSubmit>[0]['client'];
} {
  const capture: SubmitCapture = {
    bodies: [],
    optimisticArgs: [],
    discards: 0,
    clearedReferences: 0,
    consumedKeys: [],
    clearedAfterSubmit: [],
    restoredDrafts: [],
    restoredTexts: [],
    renamedTitles: [],
    promptImpl,
  };
  const client: Parameters<typeof useComposerSubmit>[0]['client'] = {
    rename: async (_id, body) => {
      capture.renamedTitles.push(body.title);
      return {} as Session;
    },
    interrupt: async () => {},
    prompt: async (_id, body) => {
      capture.bodies.push(body);
      return capture.promptImpl(body);
    },
  };
  return { capture, client };
}

async function renderSubmitHarness(args: {
  client: Parameters<typeof useComposerSubmit>[0]['client'];
  capture: SubmitCapture;
  text: string;
  references: readonly PromptReference[];
  readyAttachments: readonly (DraftAttachment & { uploaded: UploadedAttachment })[];
  session?: Session | undefined;
  host: Parameters<typeof createRoot>[0];
}): Promise<{ send: () => void; unmount: () => void }> {
  let sendRef: (() => void) | undefined;
  const { capture } = args;
  // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
  function Harness() {
    const submit = useComposerSubmit({
      client: args.client,
      sessionId: 'ses_1',
      session: args.session,
      text: args.text,
      references: args.references,
      readyAttachments: args.readyAttachments,
      uploadingAny: false,
      hasAttachmentErrors: false,
      onResetMenus: () => {},
      onClearAfterSubmit: (trimmed) => capture.clearedAfterSubmit.push(trimmed),
      onClearReferences: () => {
        capture.clearedReferences += 1;
      },
      onConsumeSubmittedDrafts: (keys) => capture.consumedKeys.push(new Set(keys)),
      onOptimisticSubmit: (sessionId, text, attachments, clientRequestId) => {
        capture.optimisticArgs.push({ sessionId, text, attachments, clientRequestId });
        return () => {
          capture.discards += 1;
        };
      },
      onRestoreDraft: (snapshot) => capture.restoredDrafts.push(snapshot),
      onRestoreText: (text) => capture.restoredTexts.push(text),
    });
    sendRef = submit.send;
    return null;
  }
  const root = createRoot(args.host);
  await act(async () => {
    root.render(React.createElement(Harness));
  });
  return {
    send: () => {
      if (sendRef === undefined) throw new Error('harness did not capture send');
      sendRef();
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
}

async function flushSubmit(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test('failed submit restores the complete draft (raw text + references + attachments) and discards the optimistic bubble', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const att = readyAttachment('draft_1', 'notes.txt');
    const rawText = 'Ask about @session:Fix-the-auth-bug now';
    const { capture, client } = makeCapture(async () => {
      throw new Error('offline');
    });
    const harness = await renderSubmitHarness({
      client,
      capture,
      text: rawText,
      references: [SESSION_REF],
      readyAttachments: [att],
      host: host as unknown as Parameters<typeof createRoot>[0],
    });
    try {
      await act(async () => {
        harness.send();
      });
      await flushSubmit();

      assert.equal(capture.bodies.length, 1, 'one prompt attempted');
      const body = capture.bodies[0] as PromptBody;
      assert.equal(typeof body.clientRequestId, 'string', 'prompt carries a correlation id');
      assert.ok((body.clientRequestId ?? '').length > 0);
      assert.equal(capture.optimisticArgs.length, 1, 'optimistic bubble launched');
      assert.equal(
        capture.optimisticArgs[0]?.clientRequestId,
        body.clientRequestId,
        'optimistic bubble and prompt share the correlation id',
      );
      assert.equal(capture.discards, 1, 'optimistic bubble discarded on failure');
      assert.equal(capture.clearedReferences, 1, 'references were cleared before the failure');
      assert.deepEqual([...(capture.consumedKeys[0] ?? [])], ['draft_1'], 'attachment draft was consumed');

      assert.equal(capture.restoredDrafts.length, 1, 'full draft snapshot restored exactly once');
      assert.deepEqual(
        capture.restoredTexts,
        [],
        'legacy text-only restore not used when snapshot restore exists',
      );
      const snapshot = capture.restoredDrafts[0] as ComposerDraftSnapshot;
      assert.equal(snapshot.text, rawText, 'restores the raw user-visible draft text, tokens intact');
      assert.deepEqual(snapshot.references, [SESSION_REF], 'references restored');
      assert.deepEqual(snapshot.attachments, [att], 'ready attachments restored');
      assert.deepEqual([...snapshot.submittedKeys], ['draft_1'], 'consumed draft keys restored');
    } finally {
      harness.unmount();
    }
  });
});

test('auto-title derives readable prose from mentions instead of leaking @session tokens', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const session = {
      id: 'ses_1',
      adapterId: 'beta',
      cwd: '/workspace/example',
      state: 'idle',
      createdAt: 0,
      updatedAt: 0,
    } as Session;
    const { capture, client } = makeCapture(async () => ({
      sessionId: 'ses_1',
      turnId: 'turn_1',
      accepted: true,
      state: 'working',
    }));
    const harness = await renderSubmitHarness({
      client,
      capture,
      session,
      text: 'Ask about @session:Fix-the-auth-bug now',
      references: [SESSION_REF],
      readyAttachments: [],
      host: host as unknown as Parameters<typeof createRoot>[0],
    });
    try {
      await act(async () => {
        harness.send();
      });
      await flushSubmit();
      assert.deepEqual(capture.renamedTitles, ['Ask about Fix the auth bug now']);
    } finally {
      harness.unmount();
    }
  });
});

test('failed attachment-only submit restores attachments with empty text', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const att = readyAttachment('draft_9', 'diagram.png');
    const { capture, client } = makeCapture(async () => {
      throw new Error('offline');
    });
    const harness = await renderSubmitHarness({
      client,
      capture,
      text: '',
      references: [],
      readyAttachments: [att],
      host: host as unknown as Parameters<typeof createRoot>[0],
    });
    try {
      await act(async () => {
        harness.send();
      });
      await flushSubmit();

      assert.equal(capture.bodies.length, 1);
      assert.equal(capture.bodies[0]?.text, undefined, 'attachment-only prompt sends no text');
      assert.equal(capture.restoredDrafts.length, 1, 'snapshot restored even though text is empty');
      const snapshot = capture.restoredDrafts[0] as ComposerDraftSnapshot;
      assert.equal(snapshot.text, '', 'empty text restored as empty');
      assert.deepEqual(snapshot.attachments, [att], 'attachment-only draft restores its attachment');
      assert.deepEqual([...snapshot.submittedKeys], ['draft_9']);
      assert.equal(capture.discards, 1);
    } finally {
      harness.unmount();
    }
  });
});

test('successful submit sends a correlation id and restores nothing', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const { capture, client } = makeCapture(async () => ({
      sessionId: 'ses_1',
      turnId: 'turn_1',
      accepted: true as const,
      state: 'working' as const,
    }));
    const harness = await renderSubmitHarness({
      client,
      capture,
      text: 'hello there',
      references: [],
      readyAttachments: [],
      host: host as unknown as Parameters<typeof createRoot>[0],
    });
    try {
      await act(async () => {
        harness.send();
      });
      await flushSubmit();

      assert.equal(capture.bodies.length, 1);
      assert.ok(
        (capture.bodies[0]?.clientRequestId ?? '').length > 0,
        'correlation id present on success path',
      );
      assert.equal(
        capture.optimisticArgs[0]?.clientRequestId,
        capture.bodies[0]?.clientRequestId,
        'optimistic bubble shares the id',
      );
      assert.deepEqual(capture.restoredDrafts, [], 'no restore on success');
      assert.deepEqual(capture.restoredTexts, [], 'no text restore on success');
      assert.equal(capture.discards, 0, 'optimistic bubble kept for fold reconciliation');
    } finally {
      harness.unmount();
    }
  });
});

test('non-session file and code references keep prompt body text clean instead of appending raw paths or fences', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const codeRef: PromptReference = {
      id: 'ref_code_1',
      kind: 'selection',
      name: 'app.ts:10-12',
      detail: '/workspace/example/src/app.ts:10-12',
      token: '@app.ts:10-12',
      path: '/workspace/example/src/app.ts',
      range: { start: 10, end: 12 },
      snippet: 'const broken = true;',
      serialized: '/workspace/example/src/app.ts:10-12\n```\nconst broken = true;\n```',
    };
    const { capture, client } = makeCapture(async () => ({
      sessionId: 'ses_1',
      turnId: 'turn_1',
      accepted: true as const,
      state: 'working' as const,
    }));
    const session = {
      id: 'ses_1',
      adapterId: 'beta',
      cwd: '/workspace/example',
      state: 'idle',
      createdAt: 0,
      updatedAt: 0,
    } as Session;
    const harness = await renderSubmitHarness({
      client,
      capture,
      session,
      text: 'Why does @app.ts:10-12 crash?',
      references: [codeRef],
      readyAttachments: [],
      host: host as unknown as Parameters<typeof createRoot>[0],
    });
    try {
      await act(async () => {
        harness.send();
      });
      await flushSubmit();

      assert.equal(capture.bodies.length, 1);
      assert.equal(capture.bodies[0]?.text, 'Why does @app.ts:10-12 crash?');
      assert.doesNotMatch(capture.bodies[0]?.text ?? '', /const broken = true/);
      assert.equal(capture.bodies[0]?.references?.length, 1);
      assert.equal(capture.bodies[0]?.references?.[0]?.id, 'ref_code_1');
    } finally {
      harness.unmount();
    }
  });
});
