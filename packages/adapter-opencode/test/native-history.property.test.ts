import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageNewestFirst } from '@dirijen/harness-kit';
import * as fc from 'fast-check';
import { messagesFromExport, readOpencodeHistory } from '../src/opencode-history.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';
import { fcParams } from './setup-fc.ts';

test('property: streamed history equals full-document folding under arbitrary byte boundaries', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          role: fc.constantFrom('user', 'assistant'),
          text: fc.constantFrom('hello', 'hé𝄞', 'white space', 'done'),
        }),
        { maxLength: 8 },
      ),
      fc.integer({ min: 1, max: 31 }),
      fc.integer({ min: 1, max: 6 }),
      async (entries, chunkSize, limit) => {
        const doc = {
          info: { future: ['ignored', { nested: true }] },
          messages: entries.map((entry, index) => ({
            id: `msg_${index}`,
            type: entry.role,
            time: { created: index },
            text: entry.text,
          })),
        };
        const bytes = new TextEncoder().encode(JSON.stringify(doc, null, 2));
        const child = fakeChild();
        const ctx = createFakeCtx({
          spawn: () => ({
            ...child,
            stdout: (async function* () {
              for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
                yield bytes.subarray(offset, offset + chunkSize);
              }
            })(),
          }),
        });
        const actual = await readOpencodeHistory({ nativeId: 'ses_property', ctx, limit });
        assert.deepEqual(actual, pageNewestFirst(messagesFromExport(doc, 'ses_property'), undefined, limit));
      },
    ),
    fcParams,
  );
});
