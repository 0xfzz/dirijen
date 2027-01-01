import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '../src/client/index.ts';
import {
  createComposerAttachmentRuntime,
  drainPendingComposerArtifacts,
  enqueueComposerArtifact,
  PENDING_COMPOSER_ARTIFACT_PERSISTED_TTL_MS,
  PENDING_COMPOSER_ARTIFACT_TTL_MS,
  type PendingArtifactStore,
  type PersistedComposerArtifactRecord,
  pendingComposerArtifactCount,
  takePendingComposerArtifacts,
} from '../src/client/plugins/composer-attachments.ts';
import { type ComposerArtifactAttachResult, createClientPluginSdk } from '../src/client/plugins/context.ts';
import { getDefaultClientRuntime } from '../src/client/plugins/legacy-runtime.ts';
import {
  type ComposerAttachmentCapability,
  ComposerAttachmentCapabilityToken,
  provideScopedCapability,
} from '../src/client/plugins/scope-tree.ts';
import type { UploadedAttachment } from '../src/contracts/api.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';

const uploaded: UploadedAttachment = {
  id: 'att_123',
  name: 'annotated.png',
  mediaType: 'image/png',
  size: 4,
  uri: 'file:///workspace/.ansambel/attachments/att_123-annotated.png',
  previewUrl: '/api/attachments/att_123',
  workspacePath: '.ansambel/attachments/att_123-annotated.png',
};

function sdkWithComposer() {
  return createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'artifact-test',
    capabilities: ['composer:providers'],
  });
}

test('plugin SDK exposes the attachments wire slice', () => {
  const client = createClient({
    baseUrl: 'http://localhost',
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'wire-attachments',
    capabilities: ['composer:providers'],
    client,
  });
  assert.equal(typeof sdk.client?.attachments.uploadAttachment, 'function');
  assert.equal(typeof sdk.client?.attachments.attachmentUrl, 'function');
  sdk.disposeAll();
});

test('composer attachArtifact uploads, renders context from the returned attachment, and attaches atomically', async () => {
  getDefaultClientRuntime().composer.clear();
  const sdk = sdkWithComposer();
  const calls: string[] = [];
  const capability: ComposerAttachmentCapability = {
    sessionId: 's1',
    async uploadAttachment(input) {
      calls.push(`upload:${input.name}:${input.blob.size}`);
      return uploaded;
    },
    addUploadedAttachment(item) {
      calls.push(`add:${item.id}`);
      return true;
    },
    appendContext(text) {
      calls.push(`append:${text}`);
      return true;
    },
    async removeUploadedAttachment(id) {
      calls.push(`remove:${id}`);
    },
  };
  const scope = { sessionId: 's1', surface: 'composer', targetId: 'composer:s1' };
  const dispose = provideScopedCapability(ComposerAttachmentCapabilityToken, scope, capability);
  try {
    const result: ComposerArtifactAttachResult = await sdk.composer.attachArtifact({
      blob: new Blob(['1234'], { type: 'image/png' }),
      fileName: 'annotated.png',
      mediaType: 'image/png',
      scope,
      buildContext: (item) => `<annotation path="${item.workspacePath ?? ''}" />`,
    });
    assert.equal(result.status, 'attached');
    assert.deepEqual(calls, [
      'upload:annotated.png:4',
      'add:att_123',
      'append:<annotation path=".ansambel/attachments/att_123-annotated.png" />',
    ]);
  } finally {
    dispose();
    sdk.disposeAll();
  }
});

test('composer attachArtifact can attach a structured mention instead of raw context text', async () => {
  getDefaultClientRuntime().composer.clear();
  const sdk = sdkWithComposer();
  const calls: string[] = [];
  const scope = { sessionId: 's1', surface: 'composer', targetId: 'composer:s1' };
  const reference = {
    id: 'annotation:att_123',
    kind: 'annotation' as const,
    name: 'Checkout',
    detail: 'Checkout · http://localhost:3000/checkout',
    token: '@annotation:Checkout',
    path: '.ansambel/attachments/att_123-annotated.png',
    serialized: '<dirijen_annotation surface="virtual-browser" />',
    annotation: {
      surface: 'virtual-browser',
      target: 'Checkout',
      markCount: 1,
      previewUrl: '/api/attachments/att_123',
      attachmentId: 'att_123',
    },
  };
  const dispose = provideScopedCapability(ComposerAttachmentCapabilityToken, scope, {
    sessionId: 's1',
    uploadAttachment: async () => uploaded,
    addUploadedAttachment: (item) => {
      calls.push(`add:${item.id}`);
      return true;
    },
    addPromptReference: (item) => {
      calls.push(`reference:${item.kind}`);
      return true;
    },
    appendContext: (text) => {
      calls.push(`append:${text}`);
      return true;
    },
    removeUploadedAttachment: async (id) => {
      calls.push(`remove:${id}`);
    },
  } satisfies ComposerAttachmentCapability);
  try {
    const result = await sdk.composer.attachArtifact({
      blob: new Blob(['1234'], { type: 'image/png' }),
      fileName: 'annotated.png',
      mediaType: 'image/png',
      scope,
      buildReference: () => reference,
    });
    assert.equal(result.status, 'attached');
    assert.deepEqual(calls, ['add:att_123', 'reference:annotation']);
  } finally {
    dispose();
    sdk.disposeAll();
  }
});

test('composer attachArtifact removes the upload when context rendering or attachment fails', async () => {
  getDefaultClientRuntime().composer.clear();
  const sdk = sdkWithComposer();
  const calls: string[] = [];
  const scope = { sessionId: 's1', surface: 'composer', targetId: 'composer:s1' };
  const dispose = provideScopedCapability(ComposerAttachmentCapabilityToken, scope, {
    sessionId: 's1',
    uploadAttachment: async () => uploaded,
    addUploadedAttachment: () => {
      calls.push('add');
      return true;
    },
    appendContext: () => true,
    removeUploadedAttachment: async (id) => {
      calls.push(`remove:${id}`);
    },
  } satisfies ComposerAttachmentCapability);
  try {
    await assert.rejects(
      () =>
        sdk.composer.attachArtifact({
          blob: new Blob(['1234']),
          fileName: 'annotated.png',
          scope,
          buildContext: () => {
            throw new Error('context failed');
          },
        }),
      /context failed/,
    );
    assert.deepEqual(calls, ['remove:att_123']);
    assert.equal(pendingComposerArtifactCount(), 0, 'failed immediate attach is never queued');
  } finally {
    dispose();
    sdk.disposeAll();
  }
});

test('composer attachArtifact queues when no composer is mounted and expires stale requests', async () => {
  getDefaultClientRuntime().composer.clear();
  const sdk = sdkWithComposer();
  try {
    const result = await sdk.composer.attachArtifact({
      blob: new Blob(['queued']),
      fileName: 'queued.png',
      buildContext: (item) => `<queued path="${item.workspacePath ?? ''}" />`,
    });
    assert.equal(result.status, 'queued');
    assert.equal(pendingComposerArtifactCount(), 1);
    const taken = takePendingComposerArtifacts();
    assert.equal(taken.length, 1);
    assert.equal(taken[0]?.fileName, 'queued.png');
    assert.equal(
      taken[0]?.buildContext(uploaded),
      '<queued path=".ansambel/attachments/att_123-annotated.png" />',
    );
    assert.equal(pendingComposerArtifactCount(), 0);
  } finally {
    sdk.disposeAll();
    getDefaultClientRuntime().composer.clear();
  }

  enqueueComposerArtifact({ blob: new Blob(['old']), fileName: 'old.png', buildContext: () => '' }, 1_000);
  assert.equal(takePendingComposerArtifacts(1_000 + PENDING_COMPOSER_ARTIFACT_TTL_MS).length, 0);
});

test('composer attachArtifact requires the composer:providers capability', async () => {
  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'no-composer',
    capabilities: [],
  });
  try {
    await assert.rejects(
      () =>
        sdk.composer.attachArtifact({
          blob: new Blob(['x']),
          fileName: 'x.png',
          buildContext: () => '',
        }),
      /composer:providers/,
    );
  } finally {
    sdk.disposeAll();
  }
});

test('drainPendingComposerArtifacts runs queued artifacts in FIFO order and rolls back failures through the capability', async () => {
  getDefaultClientRuntime().composer.clear();
  const calls: string[] = [];
  const errors: unknown[] = [];
  const cap: ComposerAttachmentCapability = {
    sessionId: 's1',
    async uploadAttachment(input) {
      calls.push(`upload:${input.name}`);
      return { ...uploaded, id: `att_${input.name}`, name: input.name };
    },
    addUploadedAttachment(item) {
      calls.push(`add:${item.id}`);
      return true;
    },
    appendContext(text) {
      calls.push(`append:${text}`);
      return true;
    },
    async removeUploadedAttachment(id) {
      calls.push(`remove:${id}`);
    },
  };
  try {
    enqueueComposerArtifact({
      blob: new Blob(['first']),
      fileName: 'first.png',
      buildContext: (item) => `<first path="${item.workspacePath ?? ''}" />`,
    });
    enqueueComposerArtifact({
      blob: new Blob(['bad']),
      fileName: 'bad.png',
      buildContext: () => {
        throw new Error('bad context');
      },
    });
    enqueueComposerArtifact({
      blob: new Blob(['third']),
      fileName: 'third.png',
      buildContext: (item) => `<third path="${item.workspacePath ?? ''}" />`,
    });

    await drainPendingComposerArtifacts(cap, {
      onError: (error) => {
        errors.push(error);
      },
    });

    assert.deepEqual(calls, [
      'upload:first.png',
      'add:att_first.png',
      `append:<first path="${uploaded.workspacePath ?? ''}" />`,
      'upload:bad.png',
      'remove:att_bad.png',
      'upload:third.png',
      'add:att_third.png',
      `append:<third path="${uploaded.workspacePath ?? ''}" />`,
    ]);
    assert.equal(errors.length, 1);
    assert.equal(pendingComposerArtifactCount(), 0);
  } finally {
    getDefaultClientRuntime().composer.clear();
  }
});

function createMemoryArtifactStore(): PendingArtifactStore & {
  readonly records: Map<string, PersistedComposerArtifactRecord>;
} {
  const records = new Map<string, PersistedComposerArtifactRecord>();
  return {
    records,
    async loadAll() {
      return [...records.values()];
    },
    async put(record) {
      records.set(record.id, record);
    },
    async remove(id) {
      records.delete(id);
    },
    async clear() {
      records.clear();
    },
  };
}

function makeCap(
  sessionId: string,
  overrides: Partial<ComposerAttachmentCapability> = {},
): { readonly cap: ComposerAttachmentCapability; readonly calls: string[] } {
  const calls: string[] = [];
  const cap: ComposerAttachmentCapability = {
    sessionId,
    async uploadAttachment(input) {
      calls.push(`upload:${sessionId}:${input.name}`);
      return { ...uploaded, id: `att_${input.name}`, name: input.name };
    },
    addUploadedAttachment(item) {
      calls.push(`add:${item.id}`);
      return true;
    },
    addPromptReference(ref) {
      calls.push(`ref:${ref.kind}:${ref.name}`);
      return true;
    },
    appendContext(text) {
      calls.push(`append:${text}`);
      return true;
    },
    async removeUploadedAttachment(id) {
      calls.push(`remove:${id}`);
    },
    ...overrides,
  };
  return { cap, calls };
}

test('targetOnly drain attaches only matching session items and keeps others intact', async () => {
  const rt = createComposerAttachmentRuntime({ clock: () => 1_000 });
  const aId = rt.enqueue({
    blob: new Blob(['a']),
    fileName: 'a.png',
    targetSessionId: 'ses_a',
    label: 'For A',
  });
  const bId = rt.enqueue({
    blob: new Blob(['b']),
    fileName: 'b.png',
    targetSessionId: 'ses_b',
    label: 'For B',
  });
  const orphanId = rt.enqueue({
    blob: new Blob(['o']),
    fileName: 'orphan.png',
    label: 'Saved for later',
  });

  const { cap, calls } = makeCap('ses_a');
  await rt.drain(cap, { now: 1_000, targetOnly: true, keepOnError: true });

  assert.deepEqual(calls, ['upload:ses_a:a.png', 'add:att_a.png']);
  const remaining = rt.peek(1_000).map((item) => item.id);
  assert.deepEqual(remaining, [bId, orphanId]);
  assert.equal(remaining.includes(aId), false);
});

test('attachOne and targetOnly drain keep failed artifacts in the queue', async () => {
  const rt = createComposerAttachmentRuntime({ clock: () => 2_000 });
  let shouldFail = true;
  const id = rt.enqueue({
    blob: new Blob(['x']),
    fileName: 'retry.png',
    targetSessionId: 'ses_1',
    label: 'Retry me',
  });
  const { cap } = makeCap('ses_1', {
    async uploadAttachment(input) {
      if (shouldFail) throw new Error('network down');
      return { ...uploaded, id: `att_${input.name}`, name: input.name };
    },
  });
  const drainErrors: unknown[] = [];
  await rt.drain(cap, {
    now: 2_000,
    targetOnly: true,
    keepOnError: true,
    onError: (err) => drainErrors.push(err),
  });
  assert.equal(drainErrors.length, 1);
  assert.equal(rt.count(2_000), 1);

  shouldFail = false;
  const result = await rt.attachOne(id, cap, { now: 2_000 });
  assert.equal(result?.id, 'att_retry.png');
  assert.equal(rt.count(2_000), 0);
});

test('clearTarget removes dead session targets and surfaces items as orphaned', () => {
  const rt = createComposerAttachmentRuntime({ clock: () => 3_000 });
  let ticks = 0;
  const unsub = rt.subscribe(() => {
    ticks += 1;
  });
  const id = rt.enqueue({
    blob: new Blob(['x']),
    fileName: 'dead.png',
    targetSessionId: 'ses_deleted',
    label: 'Dead session shot',
  });
  assert.equal(rt.clearTarget(id), true);
  assert.equal(rt.clearTarget(id), false);
  assert.equal(rt.peek(3_000)[0]?.targetSessionId, undefined);
  assert.ok(ticks >= 2);
  unsub();
});

test('persisted artifacts survive runtime recreation via PendingArtifactStore and descriptor resolver', async () => {
  const store = createMemoryArtifactStore();
  let now = 10_000;
  const firstRuntime = createComposerAttachmentRuntime({ clock: () => now, store });
  const id = firstRuntime.enqueue(
    {
      blob: new Blob(['png-bytes'], { type: 'image/png' }),
      fileName: 'shot.png',
      mediaType: 'image/png',
      targetSessionId: 'ses_reload',
      label: 'Browser annotation (1 pin)',
      detail: 'example.com',
      descriptor: {
        kind: 'test-annotation',
        data: { label: 'Homepage', note: 'Fix header' },
      },
    },
    now,
  );
  // Wait a microtask for store.put to settle.
  await Promise.resolve();
  assert.equal(store.records.size, 1);

  // Also add an already-expired record to confirm hydrate prunes it.
  await store.put({
    id: 'expired-id',
    createdAt: 0,
    blob: new Blob(['old']),
    fileName: 'old.png',
    descriptor: { kind: 'test-annotation', data: {} },
  });

  now = PENDING_COMPOSER_ARTIFACT_PERSISTED_TTL_MS + 1;
  const reloadedRuntime = createComposerAttachmentRuntime({ clock: () => now, store });
  await reloadedRuntime.hydrate(now);
  assert.equal(reloadedRuntime.count(now), 1);
  assert.equal(reloadedRuntime.peek(now)[0]?.id, id);
  assert.equal(store.records.has('expired-id'), false);

  const { cap, calls } = makeCap('ses_reload');
  // Without resolver, attachOne fails and keeps item safe in queue and store.
  await assert.rejects(() => reloadedRuntime.attachOne(id, cap, { now }), /not ready yet/i);
  assert.equal(reloadedRuntime.count(now), 1);
  assert.equal(store.records.has(id), true);

  reloadedRuntime.registerDescriptorResolver('test-annotation', (descriptor, item) => ({
    id: `ref_${item.id}`,
    kind: 'annotation',
    name: String(descriptor.data['label'] ?? 'Shot'),
    detail: String(descriptor.data['note'] ?? ''),
    token: '@annotation:Homepage',
    path: item.workspacePath ?? '.ansambel/attachments/shot.png',
    serialized: '<dirijen_annotation />',
  }));
  const res = await reloadedRuntime.attachOne(id, cap, { now });
  assert.equal(res?.id, 'att_shot.png');
  assert.deepEqual(calls, [
    'upload:ses_reload:shot.png',
    'remove:att_shot.png',
    'upload:ses_reload:shot.png',
    'add:att_shot.png',
    'ref:annotation:Homepage',
  ]);
  assert.equal(reloadedRuntime.count(now), 0);
  await Promise.resolve();
  assert.equal(store.records.has(id), false);
});
