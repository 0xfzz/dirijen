import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseClaudeCatalogWindows } from '../src/claude-model-windows.ts';

test('reads the window of each sized model', () => {
  assert.deepEqual(
    [
      ...parseClaudeCatalogWindows({
        catalog: {
          config: {
            models: [
              { id: 'm', runtime: { max_input_tokens: 200_000 } },
              { id: 'unsized', runtime: {} },
            ],
          },
        },
      }),
    ],
    [['m', 200_000]],
  );
});

test('property: any JSON yields only positive windows and never throws', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (raw) => {
      for (const size of parseClaudeCatalogWindows(raw).values()) assert.ok(size > 0);
    }),
  );
});
