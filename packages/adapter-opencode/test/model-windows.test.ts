import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseOpencodeModelWindows } from '../src/opencode-model-windows.ts';

test('reads the window of each sized model', () => {
  assert.deepEqual(
    [
      ...parseOpencodeModelWindows({
        data: [
          { providerID: 'p', id: 'm', limit: { context: 200_000 } },
          { providerID: 'p', id: 'unsized' },
        ],
      }),
    ],
    [['p/m', 200_000]],
  );
});

test('property: any JSON yields only positive windows and never throws', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (raw) => {
      for (const size of parseOpencodeModelWindows(raw).values()) assert.ok(size > 0);
    }),
  );
});
