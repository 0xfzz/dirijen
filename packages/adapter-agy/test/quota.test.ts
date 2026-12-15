/**
 * `agy usage --json` -> quota windows: remaining fraction becomes used
 * percent, disabled buckets stay as percent-less `disabled` windows (the
 * five-hour limit while the weekly one governs), groups keep their names
 * so two weekly windows stay distinguishable.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotaWindowsFromAgyUsage } from '../src/agy-quota.ts';

const RESET = '2026-12-17T02:01:17.000Z';

test('groups/buckets map to windows; disabled buckets stay without a percent', () => {
  const windows = quotaWindowsFromAgyUsage({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.25, reset_time: RESET },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 1, disabled: true },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: RESET }],
          },
        ],
      },
    },
  });
  assert.deepEqual(windows, [
    {
      status: 'allowed',
      limitType: 'Gemini Models weekly',
      windowSeconds: 604_800,
      usedPercent: 75,
      resetsAt: Date.parse(RESET),
    },
    // The five-hour bucket is reported disabled (its nominal full fraction
    // must not render as "0% used"): flagged, percent-less, still present —
    // that is the window clients show as "does not apply now".
    { status: 'allowed', limitType: 'Gemini Models 5h', windowSeconds: 18_000, disabled: true },
    {
      status: 'rejected',
      limitType: 'Claude and GPT models weekly',
      windowSeconds: 604_800,
      usedPercent: 100,
      resetsAt: Date.parse(RESET),
    },
  ]);
});

test('a payload without groups reports nothing', () => {
  assert.deepEqual(quotaWindowsFromAgyUsage({}), []);
  assert.deepEqual(quotaWindowsFromAgyUsage(null), []);
  assert.deepEqual(quotaWindowsFromAgyUsage({ command: { data: { groups: 'nope' } } }), []);
});
