/**
 * NDJSON framing invariants: arbitrary records serialized one JSON per line and
 * split at arbitrary byte boundaries (including inside multi-byte UTF-8
 * sequences) must reconstruct the identical records through `readLfLines`.
 * fast-check v4 has no `fc.chunk`, so chunk sizes are generated as integers
 * and walked cyclically over the encoded payload.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { readLfLines } from '../src/transport/json-rpc-stdio.ts';
import { fcParams } from './setup-fc.ts';

interface Record {
  text: string;
  n: number;
  flag: boolean;
}

const recordArb: fc.Arbitrary<Record> = fc.record({
  text: fc.string({ unit: 'binary' }),
  // JSON has no -0: normalize so the round-trip oracle is exact.
  n: fc.integer({ min: -1_000_000, max: 1_000_000 }).map((n) => (n === 0 ? 0 : n)),
  flag: fc.boolean(),
});

async function* byteStream(chunks: readonly Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) yield chunk;
}

function chunkBytes(bytes: Uint8Array, sizes: readonly number[]): Uint8Array[] {
  const effective = sizes.some((size) => size > 0) ? sizes : [1];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let index = 0;
  while (offset < bytes.length) {
    const size = effective[index % effective.length] ?? 1;
    index += 1;
    if (size === 0) continue;
    chunks.push(bytes.subarray(offset, offset + size));
    offset += size;
  }
  return chunks;
}

test('property: NDJSON records survive arbitrary byte-boundary splits', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(recordArb, { maxLength: 12 }),
      fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 24 }),
      fc.boolean(),
      async (records, sizes, trailingNewline) => {
        const lines = records.map((record) => JSON.stringify(record));
        const payload =
          lines.length === 0 ? '' : trailingNewline ? `${lines.join('\n')}\n` : lines.join('\n');
        const bytes = new TextEncoder().encode(payload);
        const chunks = chunkBytes(bytes, sizes);

        const received: string[] = [];
        for await (const line of readLfLines(byteStream(chunks))) received.push(line);

        assert.deepEqual(
          received.map((line) => JSON.parse(line) as unknown),
          records.map((record) => ({ ...record })),
          'split framing reconstructs the identical records',
        );
      },
    ),
    fcParams,
  );
});
