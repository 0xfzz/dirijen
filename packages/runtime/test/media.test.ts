/**
 * Runtime media ingestion: transient inline image bytes are stored before the
 * event reaches the bus/log/projection, and no raw base64/data URL survives in
 * persisted tool events or projected messages.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMediaStore, type ImageTranscoderPort } from '@dirijen/platform';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { ingestToolEvent, mediaIdsFromStreamItem } from '../src/media.ts';

const PNG_INPUT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9]);
const WEBP_OUTPUT = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const BASE64_DATA = Buffer.from(PNG_INPUT).toString('base64');
const LONG_BASE64 = 'A'.repeat(640);

function fakeTranscoder(): ImageTranscoderPort {
  return {
    async transcode() {
      return { bytes: WEBP_OUTPUT, mediaType: 'image/webp', width: 48, height: 32 };
    },
  };
}

test('ingestToolEvent replaces inline media with refs and redacts raw binary fields', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-runtime-media-'));
  try {
    const store = createMediaStore({ dir, transcoder: fakeTranscoder() });
    const event: AgentEvent = {
      type: 'tool.result',
      id: 'call-image',
      status: 'ok',
      result: {
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: LONG_BASE64 } },
          { type: 'text', text: `inline ${`data:image/png;base64,${LONG_BASE64}`}` },
        ],
      },
      activity: {
        operation: 'read',
        content: [
          {
            type: 'media',
            media: { mediaType: 'image/png', name: 'shot.png', data: `data:image/png;base64,${BASE64_DATA}` },
          },
          { type: 'text', text: 'image ready' },
        ],
      },
    };
    const ingested = await ingestToolEvent(event, store);
    assert.equal(ingested.type, 'tool.result');
    if (ingested.type === 'tool.result') {
      assert.equal(ingested.activity?.content?.length, 2);
      const media = ingested.activity?.content?.[0];
      assert.equal(media?.type, 'media');
      assert.ok(media !== undefined && media.type === 'media' && !('media' in media));
      if (media !== undefined && media.type === 'media' && !('media' in media)) {
        assert.equal(media.mediaType, 'image/webp');
        assert.equal(media.width, 48);
        assert.equal(media.name, 'shot.png');
        assert.equal(media.mediaId.length, 64);
      }
    }
    const serialized = JSON.stringify(ingested);
    assert.equal(serialized.includes(LONG_BASE64), false, 'long base64 stripped from persisted event');
    assert.equal(serialized.includes(BASE64_DATA), false, 'inline media data stripped from persisted event');
    assert.equal(serialized.includes('data:image/'), false);
    const ref = ingested.type === 'tool.result' ? ingested.activity?.content?.[0] : undefined;
    if (ref?.type === 'media' && !('media' in ref)) {
      assert.equal(await store.has(ref.mediaId), true);
      const item = {
        stream: 'agent' as const,
        seq: 1,
        at: 1,
        sessionId: 'ses_media',
        adapterId: 'synthetic',
        parentSessionId: null,
        event: ingested,
      };
      assert.deepEqual(mediaIdsFromStreamItem(item), [ref.mediaId]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('persisted log and projected transcript never contain inline image bytes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-runtime-media-turn-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mediaStore = createMediaStore({
    dir: join(dir, 'media'),
    transcoder: fakeTranscoder(),
  });
  const adapter = defineAdapter({
    id: 'synthetic',
    name: 'Synthetic',
    tier: 'T1',
    probe: async () => ({ installed: true, binary: 'x', version: '1', auth: { state: 'unknown' } }),
    capabilities: {
      streaming: true,
      resume: false,
      commands: false,
      fork: false,
      modes: false,
      images: true,
    },
    attention: {
      structured: false,
      kinds: ['permission'],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run() {
      yield { type: 'session.started', sessionId: 'native-media' };
      yield { type: 'turn.started', turnId: 'turn-media' };
      yield {
        type: 'tool.call',
        id: 'read-image',
        name: 'read',
        title: 'Read image',
        activity: {
          operation: 'read',
          label: 'Read image',
          subject: { type: 'file', path: 'shots/example.png' },
        },
      };
      yield {
        type: 'tool.result',
        id: 'read-image',
        status: 'ok',
        result: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: LONG_BASE64 } }],
        activity: {
          operation: 'read',
          content: [
            {
              type: 'media',
              media: {
                mediaType: 'image/png',
                name: 'example.png',
                data: `data:image/png;base64,${BASE64_DATA}`,
              },
            },
          ],
        },
      };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const dirijen = await createDirijen({ stateDir: dir, adapters: [adapter], mediaStore });
  t.after(() => dirijen.close());
  const session = await dirijen.sessions.create({
    adapterId: 'synthetic',
    cwd: dir,
    onNoAnswer: 'deny',
  });
  await dirijen.sessions.prompt(session.id, 'show me the image');
  const history = await dirijen.events.history({ sessionId: session.id });
  const snapshot = await dirijen.sessions.messages(session.id);
  const serialized = JSON.stringify({ history, snapshot });
  assert.equal(serialized.includes(LONG_BASE64), false);
  assert.equal(serialized.includes(BASE64_DATA), false);
  assert.equal(serialized.includes('data:image/'), false);
  assert.ok(serialized.includes('"type":"media"'));
  const toolResult = history.find((item) => item.stream === 'agent' && item.event.type === 'tool.result');
  assert.ok(toolResult !== undefined);
  const block = snapshot.flatMap((message) => message.blocks).find((b) => b.type === 'tool_call');
  assert.ok(block !== undefined && block.type === 'tool_call' && block.activity?.operation === 'read');
  const media = block.activity?.content?.find((item) => item.type === 'media');
  assert.ok(media !== undefined && media.type === 'media');
  if (media.type === 'media') assert.equal(await mediaStore.has(media.mediaId), true);
});

test('ingestToolEvent redacts inline data URLs inside declarative ToolContent blocks', async () => {
  const result = await ingestToolEvent(
    {
      type: 'tool.result',
      id: 'decl_1',
      name: 'custom_report',
      status: 'ok',
      activity: {
        operation: 'other',
        content: [
          { type: 'text', label: 'Note', text: `see data:image/png;base64,${BASE64_DATA}` },
          { type: 'markdown', label: 'Report', markdown: `![x](data:image/png;base64,${BASE64_DATA})` },
          { type: 'code', label: 'Snippet', language: 'ts', code: `const img = "${LONG_BASE64}";` },
          {
            type: 'checklist',
            label: 'Checks',
            items: [
              {
                label: `check data:image/png;base64,${BASE64_DATA}`,
                status: 'done',
                detail: `data:image/png;base64,${BASE64_DATA}`,
              },
            ],
          },
          {
            type: 'table',
            label: 'Rows',
            columns: ['name', 'val'],
            rows: [['a', `data:image/png;base64,${BASE64_DATA}`]],
          },
        ],
      },
    },
    undefined,
  );
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(BASE64_DATA), false);
  assert.equal(serialized.includes('data:image/'), false);
  assert.ok(result.type === 'tool.result' && result.activity?.content?.length === 5);
  assert.ok(result.activity?.content?.[0]?.type === 'text' && result.activity.content[0].label === 'Note');
});
