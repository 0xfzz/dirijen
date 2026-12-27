/**
 * Quota usage helpers: the merge rule must match core's Session.quota fold,
 * and labels must humanize provider vocabulary without inventing durations.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdapterInfo, Message, QuotaWindow, Session, StreamItem } from '@dirijen/web-sdk';
import { patchSessionFromEvent } from '../src/client/hooks/use-sessions.ts';
import {
  applyQuotaEvent,
  formatQuotaReset,
  isShortQuotaWindow,
  mergeQuotaWindows,
  quotaDisabled,
  quotaLabel,
  quotaLevel,
  sortedQuota,
} from '../src/client/lib/quota.ts';
import { effortLevelsOf } from '../src/client/thread/controls/effort-control.tsx';
import { toMarkdown } from '../src/server/transcript-markdown.ts';

const window1: QuotaWindow = {
  status: 'allowed',
  limitType: 'five_hour',
  windowSeconds: 18_000,
  usedPercent: 2,
  resetsAt: 1_800_000_000_000,
};

test('a partial quota report merges into its window, defined fields only', () => {
  const next = applyQuotaEvent([window1], {
    status: 'warning',
    limitType: 'five_hour',
    windowSeconds: 18_000,
    usedPercent: 93,
  });
  assert.deepEqual(next, [{ ...window1, status: 'warning', usedPercent: 93 }]);
});

test('composite identity: same duration, different group = different windows', () => {
  const next = applyQuotaEvent([window1], {
    status: 'allowed',
    limitType: 'seven_day_opus',
    windowSeconds: 604_800,
    usedPercent: 10,
  });
  assert.equal(next?.length, 2);
});

test('a partial report that omits status keeps the status core folded in', () => {
  const next = applyQuotaEvent([{ ...window1, status: 'warning' }], {
    limitType: 'five_hour',
    windowSeconds: 18_000,
    usedPercent: 95,
  } as QuotaWindow);
  assert.deepEqual(next, [{ ...window1, status: 'warning', usedPercent: 95 }]);
});

test('mergeQuotaWindows folds a live reading into one row per window', () => {
  const merged = mergeQuotaWindows([
    window1,
    { status: 'warning', limitType: 'five_hour', windowSeconds: 18_000, usedPercent: 93 },
    { status: 'allowed', limitType: 'seven_day', windowSeconds: 604_800, usedPercent: 32 },
  ]);
  assert.deepEqual(merged, [
    { ...window1, status: 'warning', usedPercent: 93 },
    { status: 'allowed', limitType: 'seven_day', windowSeconds: 604_800, usedPercent: 32 },
  ]);
  assert.deepEqual(mergeQuotaWindows([]), []);
});

test('a report with no defined field changes nothing', () => {
  assert.equal(applyQuotaEvent([window1], { status: undefined } as never), null);
});

test('quotaLabel humanizes provider labels and falls back to duration', () => {
  assert.equal(quotaLabel(window1), 'Five-hour');
  assert.equal(quotaLabel({ status: 'allowed', limitType: 'seven_day' }), 'Seven-day');
  assert.equal(quotaLabel({ status: 'allowed', limitType: 'seven_day_opus' }), 'Seven-day opus');
  assert.equal(quotaLabel({ status: 'allowed', limitType: 'Gemini Models weekly' }), 'Gemini Models weekly');
  assert.equal(
    quotaLabel({ status: 'allowed', limitType: 'primary', windowSeconds: 2_592_000 }),
    '30-day window',
  );
  assert.equal(quotaLabel({ status: 'allowed' }), 'Quota');
});

test('formatQuotaReset renders the countdown', () => {
  const now = 1_800_000_000_000;
  assert.equal(
    formatQuotaReset(now + 4 * 86_400_000 + 13 * 3_600_000 + 15 * 60_000, now),
    'Resets in 4d 13h 15m',
  );
  assert.equal(formatQuotaReset(now + 2 * 3_600_000 + 5 * 60_000, now), 'Resets in 2h 5m');
  assert.equal(formatQuotaReset(now - 1000, now), 'Reset due');
  assert.equal(formatQuotaReset(undefined, now), '');
});

test('isShortQuotaWindow bands the five-hour window primary, day-plus windows secondary', () => {
  assert.equal(isShortQuotaWindow(window1), true);
  assert.equal(isShortQuotaWindow({ status: 'allowed', windowSeconds: 604_800 }), false);
  assert.equal(isShortQuotaWindow({ status: 'allowed' }), false);
  assert.equal(isShortQuotaWindow({ status: 'allowed', windowSeconds: 0 }), false);
});

test('a not-in-effect window sorts after live windows of its duration and reads unranked', () => {
  const live5h: QuotaWindow = {
    status: 'allowed',
    limitType: 'a 5h',
    windowSeconds: 18_000,
    usedPercent: 10,
  };
  const dormant5h: QuotaWindow = {
    status: 'allowed',
    limitType: 'b 5h',
    windowSeconds: 18_000,
    disabled: true,
  };
  const weekly: QuotaWindow = {
    status: 'allowed',
    limitType: 'a weekly',
    windowSeconds: 604_800,
    usedPercent: 100,
  };
  assert.deepEqual(sortedQuota([dormant5h, weekly, live5h]), [live5h, dormant5h, weekly]);
  assert.equal(quotaDisabled(dormant5h), true);
  assert.equal(quotaDisabled(live5h), false);
  assert.equal(quotaLevel({ ...dormant5h, usedPercent: 100 }), 'normal');
});

test('sortedQuota puts the shortest window first; quotaLevel follows percent and status', () => {
  const weekly: QuotaWindow = { status: 'allowed', windowSeconds: 604_800, usedPercent: 90 };
  const short: QuotaWindow = { status: 'allowed', windowSeconds: 18_000, usedPercent: 85 };
  assert.deepEqual(sortedQuota([weekly, short]), [short, weekly]);
  assert.equal(quotaLevel({ status: 'allowed', usedPercent: 95 }), 'critical');
  assert.equal(quotaLevel({ status: 'warning', usedPercent: 10 }), 'warning');
  assert.equal(quotaLevel({ status: 'allowed', usedPercent: 10 }), 'normal');
});

test('patchSessionFromEvent folds a quota event into session.quota', () => {
  const session = { id: 's', adapterId: 'harness', availableModes: [] } as unknown as Session;
  const item = {
    stream: 'agent',
    seq: 1,
    at: 1,
    sessionId: 's',
    event: {
      type: 'quota',
      status: 'allowed',
      limitType: 'seven_day',
      windowSeconds: 604_800,
      usedPercent: 32,
    },
  } as unknown as StreamItem;
  const patched = patchSessionFromEvent(session, item);
  assert.deepEqual(patched?.quota, [
    { status: 'allowed', limitType: 'seven_day', windowSeconds: 604_800, usedPercent: 32 },
  ]);
});

test('a live reading folded over reported windows refreshes its own and keeps the rest', () => {
  // The details panel merges live over reported (reported first): a window
  // the live snapshot omits (a secondary left null) must not vanish, and a
  // window it carries wins field-by-field.
  const reported: QuotaWindow[] = [
    window1,
    { status: 'allowed', limitType: 'seven_day', windowSeconds: 604_800, usedPercent: 32 },
  ];
  const live: QuotaWindow[] = [
    { status: 'warning', limitType: 'five_hour', windowSeconds: 18_000, usedPercent: 80 },
  ];
  const merged = mergeQuotaWindows([...reported, ...live]);
  assert.deepEqual(merged, [
    { ...window1, status: 'warning', usedPercent: 80 },
    { status: 'allowed', limitType: 'seven_day', windowSeconds: 604_800, usedPercent: 32 },
  ]);
});

test('patchSessionFromEvent clears the learned effort catalogue on a model change', () => {
  const session = {
    id: 's',
    adapterId: 'harness',
    availableModes: [],
    availableEfforts: [{ id: 'high', name: 'High' }],
    activeEffort: 'high',
    effort: 'high',
  } as unknown as Session;
  const item = {
    stream: 'runtime',
    seq: 2,
    at: 2,
    sessionId: 's',
    event: { type: 'session.model', sessionId: 's', model: 'other-model' },
  } as unknown as StreamItem;
  const patched = patchSessionFromEvent(session, item);
  assert.equal(patched?.model, 'other-model');
  assert.equal(
    patched?.availableEfforts,
    undefined,
    'previous model’s levels reset to unlearned so warm-up can learn the new model',
  );
  assert.equal(patched?.activeEffort, undefined);
  assert.equal(patched?.effort, 'high', 'the selection itself survives');
});

test('effortLevelsOf prefers thought config choices over availableEfforts over static adapter levels', () => {
  const adapter = {
    effort: { levels: [{ id: 'static', name: 'Static' }] },
  } as unknown as AdapterInfo;

  const fromConfig = effortLevelsOf(
    {
      availableEfforts: [{ id: 'learned', name: 'Learned' }],
      configOptions: [
        {
          id: 'thinkingLevel',
          name: 'Thinking',
          category: 'thought',
          type: 'select',
          current: 'high',
          choices: [{ value: 'high', name: 'High' }],
        },
      ],
    } as unknown as Session,
    adapter,
  );
  assert.deepEqual(
    fromConfig.map((c) => c.id),
    ['high'],
  );

  const fromAvailable = effortLevelsOf(
    { availableEfforts: [{ id: 'learned', name: 'Learned' }], configOptions: [] } as unknown as Session,
    adapter,
  );
  assert.deepEqual(
    fromAvailable.map((c) => c.id),
    ['learned'],
  );

  const fromAdapter = effortLevelsOf(
    { availableEfforts: [], configOptions: [] } as unknown as Session,
    adapter,
  );
  assert.deepEqual(
    fromAdapter.map((c) => c.id),
    ['static'],
  );
});

test('toMarkdown formats usage blocks as structured key/value pairs', () => {
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: 's1',
      seq: 1,
      at: 1,
      role: 'assistant',
      blocks: [{ type: 'usage', inputTokens: 120, outputTokens: 45 }],
    },
  ];
  const md = toMarkdown(messages);
  assert.ok(md.includes('_usage: inputTokens: 120 · outputTokens: 45_'), `unexpected markdown:\n${md}`);
});
