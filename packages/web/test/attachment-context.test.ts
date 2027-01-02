import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { isRecord, registerPromptReferenceKind } from '@dirijen/web-sdk';
import { createClientState } from '../src/server/client-state.ts';
import { materializeSessionContextReferences } from '../src/server/routes/prompt-context.ts';
import { createWireApp } from '../src/server/wire.ts';
import { post } from './helpers.ts';

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function registerWidgetReferenceKind(t: TestContext): void {
  const dispose = registerPromptReferenceKind(
    {
      kind: 'widget',
      label: 'Widget',
      blockSlug: 'widget',
      normalizePath: (path) => {
        const trimmed = path.trim().replace(/\\/g, '/');
        if (!trimmed.startsWith('.ansambel/attachments/') || trimmed.includes('/../')) return null;
        return trimmed;
      },
      parseData: (raw) => {
        if (!isRecord(raw)) return undefined;
        const title = typeof raw['title'] === 'string' ? raw['title'].trim() : '';
        if (title === '') return undefined;
        const count =
          typeof raw['count'] === 'number' && Number.isFinite(raw['count'])
            ? Math.max(0, Math.trunc(raw['count']))
            : 0;
        const previewUrl =
          typeof raw['previewUrl'] === 'string' && raw['previewUrl'].startsWith('/api/attachments/')
            ? raw['previewUrl']
            : undefined;
        return { title, count, ...(previewUrl !== undefined ? { previewUrl } : {}) };
      },
      recoverFromBlock: (block) => {
        if (block.slug !== 'widget') return null;
        const title = block.attributes['title']?.trim() ?? '';
        const path = block.children.find((child) => child.tag === 'widget-image')?.attributes['path']?.trim();
        if (title === '' || path === undefined) return null;
        const count = Number.parseInt(block.attributes['count'] ?? '0', 10);
        return {
          name: title,
          path,
          detail: title,
          data: { title, count: Number.isFinite(count) ? count : 0 },
        };
      },
      context: {
        group: 'widget',
        format(references) {
          const blocks = references.map((ref) => ref.serialized.trim()).filter((block) => block !== '');
          return blocks.length > 0 ? blocks.join('\n\n') : undefined;
        },
      },
    },
    { pluginId: 'test-widget', layer: 'user', order: 5 },
  );
  t.after(dispose);
}

test('prompt attachments send a <dirijen_attachment> path block to the harness while keeping the visible prompt clean', async (t) => {
  registerWidgetReferenceKind(t);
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
  assert.equal(staged.workspacePath, blockPath, 'staged upload returns the workspace-relative path');
  assert.deepEqual(await readFile(join(dir, blockPath)), pngBytes, 'block path resolves to the staged file');

  // Attachment-only prompts keep the synthetic text while still carrying the block.
  const res2 = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({ attachments: [{ id: staged.id }] }),
  );
  assert.equal(res2.status, 202);
  assert.equal(promptCalls[1]?.text, 'See attached.');
  assert.match(String(promptCalls[1]?.opts['referencedContext'] ?? ''), /<dirijen_attachment\b/);

  const widgetBlock = [
    '<dirijen_widget title="Checkout" count="1" url="http://localhost:3000/checkout">',
    `  <widget-image path="${staged.workspacePath}" attachment-id="${staged.id}" />`,
    '</dirijen_widget>',
  ].join('\n');
  const res3 = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({
      text: 'fix the button',
      attachments: [{ id: staged.id }],
      references: [
        {
          id: 'widget:screen-shot',
          kind: 'widget',
          name: 'Checkout',
          detail: 'Checkout · http://localhost:3000/checkout',
          token: '@widget:Checkout',
          path: staged.workspacePath,
          serialized: widgetBlock,
          data: {
            title: 'Checkout',
            count: 1,
            previewUrl: '/api/attachments/att_123',
          },
        },
      ],
    }),
  );
  assert.equal(res3.status, 202);
  assert.equal(promptCalls[2]?.text, 'fix the button', 'raw reference XML stays out of the visible prompt');
  assert.doesNotMatch(promptCalls[2]?.text ?? '', /<dirijen_widget/);
  const widgetContext = String(promptCalls[2]?.opts['referencedContext'] ?? '');
  assert.ok(widgetContext.includes(widgetBlock), 'widget block rides as referenced context');
  assert.match(widgetContext, /<dirijen_attachment\b/);
});

test('plugin prompt references sanitize metadata and ignore unsafe payloads', async (t) => {
  registerWidgetReferenceKind(t);
  const widgetBlock = '<dirijen_widget title="Checkout" count="2">\n</dirijen_widget>';
  const base = {
    id: 'widget:shot',
    kind: 'widget',
    name: 'Checkout',
    detail: 'Checkout · http://localhost:3000/checkout',
    token: '@widget:Checkout',
    path: '.ansambel/attachments/att_123-shot.png',
    serialized: widgetBlock,
    data: {
      title: 'Checkout',
      count: 2,
      previewUrl: 'https://untrusted.example/preview.png',
    },
  } satisfies Record<string, unknown>;
  const resolved = await materializeSessionContextReferences(
    {} as never,
    {} as never,
    { cwd: '/workspace' } as never,
    'please fix the button',
    [base],
  );
  assert.equal(resolved.text, 'please fix the button');
  assert.equal(resolved.referencedContext, widgetBlock);
  assert.equal(resolved.promptReferences.length, 1);
  assert.equal(resolved.promptReferences[0]?.kind, 'widget');
  assert.deepEqual(resolved.promptReferences[0]?.data, {
    title: 'Checkout',
    count: 2,
  });
  const dropped = await materializeSessionContextReferences(
    {} as never,
    {} as never,
    { cwd: '/workspace' } as never,
    'bad',
    [
      { ...base, path: 'tmp/shot.png' },
      { ...base, serialized: 'not a widget block' },
    ],
  );
  assert.equal(dropped.promptReferences.length, 0);
  assert.equal(dropped.referencedContext, undefined);
});

test('session references stay out of promptReferences chips', async () => {
  const resolved = await materializeSessionContextReferences(
    {} as never,
    {} as never,
    { cwd: '/workspace' } as never,
    'Continue @session:Fix-auth-bug what is this',
    [
      {
        id: 'session:ses_source',
        kind: 'session',
        name: 'Fix auth bug',
        detail: 'ses_source',
        token: '@session:Fix-auth-bug',
        path: 'ses_source',
        sessionId: 'ses_source',
        adapterId: 'agy',
        context: 'agy',
        serialized: '@session:Fix-auth-bug',
      },
      {
        id: 'ref_file',
        kind: 'file',
        name: 'app.ts',
        detail: '/workspace/app.ts',
        token: '@app.ts',
        path: '/workspace/app.ts',
        serialized: '/workspace/app.ts',
      },
    ],
  );
  assert.equal(resolved.text, 'Continue what is this');
  assert.deepEqual(resolved.sessionMentions, [
    { sessionId: 'ses_source', title: 'Fix auth bug', adapterId: 'agy' },
  ]);
  assert.deepEqual(
    resolved.promptReferences.map((ref) => ref.kind),
    ['file'],
    'session mentions render only through sessionMentions, not as duplicate prompt-reference chips',
  );
});

test('legacy inline prompt reference blocks become chips and stay in outbound context', async (t) => {
  registerWidgetReferenceKind(t);
  const widgetBlock = [
    '<dirijen_widget title="Checkout" count="2" url="http://localhost:3000/checkout">',
    '  <widget-image path=".ansambel/attachments/att_123-shot.png" attachment-id="att_123" />',
    '</dirijen_widget>',
  ].join('\n');
  const resolved = await materializeSessionContextReferences(
    {} as never,
    {} as never,
    { cwd: '/workspace' } as never,
    `fix the button\n\n${widgetBlock}`,
    undefined,
  );
  assert.equal(resolved.text, 'fix the button', 'raw inline block is stripped from visible prompt');
  assert.equal(resolved.promptReferences.length, 1);
  assert.equal(resolved.promptReferences[0]?.kind, 'widget');
  assert.equal(resolved.promptReferences[0]?.name, 'Checkout');
  assert.deepEqual(resolved.promptReferences[0]?.data, { title: 'Checkout', count: 2 });
  assert.ok(resolved.referencedContext?.includes(widgetBlock), 'recovered block still rides to the harness');

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-legacy-reference-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });
  const decorated = clientState.decorateMessages('ses_legacy', [
    {
      id: 'msg_legacy',
      sessionId: 'ses_legacy',
      seq: 3,
      at: 1,
      role: 'user',
      blocks: [{ type: 'text', text: `fix the button\n\n${widgetBlock}` }],
    },
  ]);
  assert.equal(decorated[0]?.blocks[0]?.type, 'text');
  assert.equal(decorated[0]?.blocks[0]?.type === 'text' ? decorated[0].blocks[0].text : '', 'fix the button');
  assert.equal(decorated[0]?.promptReferences?.[0]?.kind, 'widget');
  assert.equal(decorated[0]?.promptReferences?.[0]?.name, 'Checkout');
});

test('attachment upload rejects an explicit unknown session instead of using temp storage', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-attachment-unknown-session-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });
  const wire = createWireApp({
    dirijen: {
      sessions: { get: async () => null },
      events: { subscribe: async function* () {}, history: async () => [] },
      adapters: { list: async () => [], get: async () => null },
      views: {},
    } as never,
    clientState: clientState as never,
    version: 'test',
  });
  t.after(() => wire.dispose());
  const res = await wire.app.request('/api/attachments?name=shot.png&sessionId=missing', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(res.status, 404);
});
