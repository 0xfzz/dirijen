import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStateMediaStore, type ImageTranscoderPort } from '@dirijen/platform';
import type { Message, ToolContent } from '@dirijen/web-sdk';
import { sanitizeMessagesForCache } from '../src/client/thread/offline-sanitize.ts';
import { toMarkdown } from '../src/server/transcript-markdown.ts';
import { boot } from './helpers.ts';

const PNG_INPUT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7]);
const WEBP_OUTPUT = new Uint8Array([0x52, 0x49, 0x46, 0x46, 2, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const fakeTranscoder: ImageTranscoderPort = {
  async transcode() {
    return { bytes: WEBP_OUTPUT, mediaType: 'image/webp', width: 320, height: 200 };
  },
};
const BASE64 = Buffer.from(PNG_INPUT).toString('base64');

test('media route serves immutable safe raster bytes with auth and cache headers', async (t) => {
  const booted = await boot({ password: 'test-passphrase' });
  t.after(() => booted.dispose());
  const store = createStateMediaStore(booted.stateDir, { transcoder: fakeTranscoder });
  const stored = await store.put({
    data: PNG_INPUT,
    mediaType: 'image/png',
    name: 'screenshot.png',
  });
  assert.ok(stored !== undefined);
  const url = `/api/media/${stored.mediaId}`;
  const unauth = await fetch(`${booted.server.url}${url}`);
  assert.equal(unauth.status, 401, 'media route inherits auth middleware');

  const res = await booted.fetch(url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('cache-control') ?? '', /immutable/);
  assert.match(res.headers.get('content-disposition') ?? '', /^inline;/);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [...WEBP_OUTPUT]);

  assert.equal((await booted.fetch(`/api/media/${encodeURIComponent('../../etc/passwd')}`)).status, 404);
  assert.equal((await booted.fetch('/api/media/not-a-media-id')).status, 404);
  assert.equal((await booted.fetch('/api/media/svg')).status, 404);

  // Markdown export references the media route and never inlines bytes.
  const message: Message = {
    id: 'm1',
    sessionId: 's1',
    seq: 1,
    at: 1,
    role: 'assistant',
    blocks: [
      {
        type: 'tool_call',
        id: 't1',
        name: 'read',
        status: 'ok',
        activity: {
          operation: 'read',
          label: 'Read image',
          subject: { type: 'file', path: 'shots/screenshot.png' },
          content: [
            {
              type: 'media',
              mediaId: stored.mediaId,
              mediaType: stored.mediaType,
              name: 'screenshot.png',
              ...(stored.width !== undefined ? { width: stored.width } : {}),
              ...(stored.height !== undefined ? { height: stored.height } : {}),
              bytes: stored.bytes,
            } satisfies ToolContent,
          ],
        },
      },
    ],
  } as Message;
  const markdown = toMarkdown([message]);
  assert.match(markdown, new RegExp(`/api/media/${stored.mediaId}`));
  assert.equal(markdown.includes('data:image/'), false);
  assert.equal(markdown.includes(BASE64), false);

  // Offline cache sanitizer drops inline blobs but keeps media refs.
  const dirty: Message = {
    ...message,
    blocks: [
      {
        type: 'tool_call',
        id: 't1',
        name: 'read',
        status: 'ok',
        result: { image: `data:image/png;base64,${BASE64}`, blob: 'A'.repeat(600) },
        activity: {
          operation: 'read',
          content: [
            {
              type: 'media',
              mediaId: stored.mediaId,
              mediaType: 'image/webp',
              name: 'screenshot.png',
            },
            { type: 'text', text: `inline data:image/png;base64,${BASE64}` },
          ],
        },
      },
    ],
  };
  const sanitized = sanitizeMessagesForCache([dirty]);
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes(BASE64), false);
  assert.equal(serialized.includes('data:image/'), false);
  assert.equal(serialized.includes('A'.repeat(600)), false);
  assert.ok(serialized.includes(stored.mediaId), 'media refs survive cache sanitization');
});
