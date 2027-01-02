import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseCodexModelWindows } from '../src/codex-model-windows.ts';

test('reads the window of each sized model', () => {
  assert.deepEqual(
    [
      ...parseCodexModelWindows({
        models: [
          { slug: 'm', context_window: 272_000, effective_context_window_percent: 95 },
          { slug: 'unsized' },
        ],
      }),
    ],
    [['m', 258_400]],
  );
});

test('property: any JSON yields only positive windows and never throws', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (raw) => {
      for (const size of parseCodexModelWindows(raw).values()) assert.ok(size > 0);
    }),
  );
});
