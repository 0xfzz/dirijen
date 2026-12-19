import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClientState } from '../src/server/client-state.ts';
import { createWireApp } from '../src/server/wire.ts';
import { post } from './helpers.ts';

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('prompt attachments send a <dirijen_attachment> path block to the harness while keeping the visible prompt clean', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-attachment-context-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ws = await clientState.createWorkspace({ name: 'Work' });
  const activeSession = {
    id: 'ses_active',
    adapterId: 'demo-attach',
    cwd: dir,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    parentSessionId: null,
  };
  await clientState.onSessionCreated(activeSession as never, ws.id);

  const staged = await clientState.attachments.stage({
    data: pngBytes,
    name: 'screen shot.png',
    mediaType: 'image/png',
    cwd: dir,
  });

  const promptCalls: Array<{ text: string; opts: Record<string, unknown> }> = [];
  const dirijen = {
    sessions: {
      list: async () => [activeSession],
      get: async () => activeSession,
      prompt: async (_id: string, text: string, opts: Record<string, unknown>) => {
        promptCalls.push({ text, opts });
        return {
          id: 'turn_1',
          sessionId: 'ses_active',
          prompt: text,
          startedAt: Date.now(),
          completedAt: Date.now(),
          stopReason: 'end_turn',
          text: 'ok',
        };
      },
    },
    events: {
      subscribe: async function* () {},
      history: async () => [],
    },
    adapters: { list: async () => [], get: async () => null },
    views: {},
    recall: { stats: async () => ({}), config: async () => ({}) },
    policy: {},
  };

  const wire = createWireApp({
    dirijen: dirijen as never,
    clientState: clientState as never,
    version: 'test',
  });
  t.after(() => wire.dispose());

  const res = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({ text: 'check this screenshot', attachments: [{ id: staged.id }] }),
  );
  assert.equal(res.status, 202);
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0]?.text, 'check this screenshot', 'visible prompt stays clean');

  const referencedContext = String(promptCalls[0]?.opts['referencedContext'] ?? '');
  assert.match(referencedContext, /<dirijen_attachment\b/);
  assert.match(referencedContext, /<\/dirijen_attachment>/);
  assert.match(
    referencedContext,
    /<file name="screen shot\.png" path="\.ansambel\/attachments\/att_[^"]+-screen_shot\.png" mediaType="image\/png" \/>/,
  );
  assert.ok(
    !referencedContext.includes(dir),
    'staged attachment paths stay workspace-relative in the prompt block',
  );

  const attachments = promptCalls[0]?.opts['attachments'] as Array<{ uri: string }>;
  assert.equal(attachments[0]?.uri, staged.uri, 'core still receives the real file URI for inline delivery');
  assert.ok(staged.uri.startsWith('file://'));
  const blockPath = /path="([^"]+)"/.exec(referencedContext)?.[1];
  assert.ok(blockPath);
  assert.deepEqual(await readFile(join(dir, blockPath)), pngBytes, 'block path resolves to the staged file');

  // Attachment-only prompts keep the synthetic text while still carrying the block.
  const res2 = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({ attachments: [{ id: staged.id }] }),
  );
  assert.equal(res2.status, 202);
  assert.equal(promptCalls[1]?.text, 'See attached.');
  assert.match(String(promptCalls[1]?.opts['referencedContext'] ?? ''), /<dirijen_attachment\b/);
});
