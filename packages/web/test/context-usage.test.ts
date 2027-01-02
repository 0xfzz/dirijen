/**
 * The composer's context meter (pure helpers).
 *
 * Three properties matter here, and each is a bug that would be invisible in a
 * screenshot:
 *
 *   1. a missing window — or a known window with no fresh token count, the
 *      post-compaction state — must NOT render as a confident "0%": a
 *      percentage with no denominator, or a zero numerator nobody reported,
 *      is invented;
 *   2. the streaming estimate must never be added to a MEASURED figure for the
 *      same turn, or the same text is counted twice;
 *   3. the warning thresholds must fire where the UI claims they do (80 / 95).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, Message } from '@dirijen/web-sdk';
import * as fc from 'fast-check';
import {
  clampPercent,
  compactionInFlight,
  completeReading,
  contextDisplay,
  contextLevel,
  estimateTokens,
  estimateTranscript,
  formatTokens,
  formatUsageSummary,
  inFlightTokens,
  liveContext,
  measuredContext,
} from '../src/client/lib/context-usage.ts';

const msg = (role: Message['role'], blocks: Block[], seq = 1): Message => ({
  id: `m${seq}`,
  sessionId: 's',
  seq,
  at: 0,
  role,
  blocks,
});

test('formatTokens is compact and tabular', () => {
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1000), '1.0k');
  assert.equal(formatTokens(8400), '8.4k');
  assert.equal(formatTokens(44_978), '45k');
  assert.equal(formatTokens(200_000), '200k');
  assert.equal(formatTokens(1_000_000), '1M');
  assert.equal(formatTokens(1_200_000), '1.2M');
});

test('formatUsageSummary lists token figures, omits absent ones, never invents zeros', () => {
  assert.equal(
    formatUsageSummary({
      inputTokens: 120,
      outputTokens: 30,
      cachedInputTokens: 10,
      cacheWriteTokens: 4,
      reasoningTokens: 12,
      contextTokens: 45_000,
      contextWindow: 200_000,
      costUsd: 0.0123,
    }),
    'input 120 · output 30 · cached 10 · cache write 4 · reasoning 12 · context 45k / 200k · $0.0123',
  );
  assert.equal(formatUsageSummary({}), '');
  assert.equal(formatUsageSummary({ contextTokens: 1000 }), 'context 1.0k');
});

test('the thresholds fire at 80 and 95, and the percentage is clamped', () => {
  assert.equal(contextLevel(0), 'normal');
  assert.equal(contextLevel(79.9), 'normal');
  assert.equal(contextLevel(80), 'warning');
  assert.equal(contextLevel(94.9), 'warning');
  assert.equal(contextLevel(95), 'critical');
  assert.equal(contextLevel(150), 'critical');
  assert.equal(clampPercent(-5), 0);
  assert.equal(clampPercent(150), 100);
  assert.equal(clampPercent(Number.NaN), 0);
});

test('a missing window renders em-dashes, never a confident 0%', () => {
  const view = contextDisplay({ tokens: 45_000 });
  assert.equal(view.hasPercent, false);
  assert.equal(view.percentLabel, '—');
  assert.equal(view.maxLabel, '—');
  assert.equal(view.compactLabel, '45k used');
  assert.equal(view.fillPercent, 0);

  const nothing = contextDisplay(null);
  assert.equal(nothing.compactLabel, '— / —');
  assert.equal(nothing.hasPercent, false);
});

test('a window without a token count renders unknown usage, never a fabricated 0%', () => {
  // The post-compaction state: the token figure was cleared because it measured
  // the pre-compaction context, but the window size survives until the next
  // turn reports. Rendering "0% / 1M" there claims an empty window — the
  // compacted context (summary + system + tools) is real and non-zero; it is
  // simply unmeasured until then.
  const view = contextDisplay({ contextWindow: 200_000 });
  assert.equal(view.hasPercent, false);
  assert.equal(view.hasWindow, true);
  assert.equal(view.percentLabel, '—');
  assert.equal(view.tokensLabel, '—');
  assert.equal(view.maxLabel, '200k');
  assert.equal(view.compactLabel, '— / 200k');
  assert.equal(view.fillPercent, 0);
});

test('a full reading becomes percent / window', () => {
  const view = contextDisplay({ tokens: 44_978, contextWindow: 1_000_000 });
  assert.equal(view.percentLabel, '4%');
  assert.equal(view.tokensLabel, '45k');
  assert.equal(view.maxLabel, '1M');
  assert.equal(view.compactLabel, '4% / 1M');
  assert.equal(view.level, 'normal');
  assert.equal(view.fillPercent, 4.4978);
});

test('the newest usage block wins, and a fieldless one is skipped', () => {
  const messages = [
    msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }], 1),
    msg('user', [{ type: 'text', text: 'hi' }], 2),
    // An empty usage block must not read as "a comfortably empty window".
    msg('assistant', [{ type: 'usage' }, { type: 'usage', contextTokens: 90, contextWindow: 100 }], 3),
  ];
  assert.deepEqual(measuredContext(messages), { tokens: 90, contextWindow: 100 });
  assert.equal(measuredContext([]), null);
  assert.equal(measuredContext([msg('assistant', [{ type: 'text', text: 'no usage here' }])]), null);
});

test('the estimate counts only a streaming assistant reply', () => {
  const streaming = [msg('assistant', [{ type: 'text', text: 'x'.repeat(400) }])];
  assert.equal(inFlightTokens(streaming), 100);
  // A user message is not the model's context yet.
  assert.equal(inFlightTokens([msg('user', [{ type: 'text', text: 'x'.repeat(400) }])]), 0);
  // Once this turn's own usage lands it is measured; adding an estimate would
  // count the same text twice.
  const settled = [
    msg('assistant', [
      { type: 'text', text: 'x'.repeat(400) },
      { type: 'usage', contextTokens: 100 },
    ]),
  ];
  assert.equal(inFlightTokens(settled), 0);
  // `thinking` carries its prose in `text` (core normalises it that way).
  assert.equal(inFlightTokens([msg('assistant', [{ type: 'thinking', text: 'y'.repeat(40) }])]), 10);
  assert.equal(estimateTokens('abcd'), 1);
});

test('live usage adds the estimate only while a turn is running, clamped', () => {
  const messages = [
    msg('assistant', [{ type: 'usage', contextTokens: 1000, contextWindow: 10_000 }], 1),
    msg('assistant', [{ type: 'text', text: 'y'.repeat(400) }], 2),
  ];
  assert.equal(liveContext(messages, false)?.tokens, 1000, 'idle: the measured figure only');
  assert.equal(liveContext(messages, true)?.tokens, 1100, 'streaming: measured + estimate');

  const tight = [
    msg('assistant', [{ type: 'usage', contextTokens: 9_990, contextWindow: 10_000 }], 1),
    msg('assistant', [{ type: 'text', text: 'y'.repeat(400) }], 2),
  ];
  assert.equal(liveContext(tight, true)?.tokens, 10_000, 'never overflows the window');

  // No reading at all means no meter, not a zeroed one.
  assert.equal(liveContext([msg('user', [{ type: 'text', text: 'hi' }])], true), null);
});

test('live session telemetry wins over the transcript and survives a pruned log', () => {
  const stale = [msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }], 1)];
  // After compaction the harness reported a fresh reading; the transcript still
  // shows the old one (or has been pruned entirely).
  const reported = { tokens: 12, contextWindow: 100 };
  const usage = { contextTokens: 12, contextWindow: 100 };
  assert.deepEqual(liveContext(stale, false, usage), reported);
  assert.deepEqual(liveContext([], false, usage), reported);

  // A partial report fills only its field; the rest comes from the transcript.
  assert.deepEqual(liveContext(stale, false, { contextWindow: 200 }), {
    tokens: 10,
    contextWindow: 200,
  });
});

test('a mid-turn usage report is not counted twice', () => {
  // ACP sends usage as the turn progresses. The same event lands both in the
  // transcript (with a usage block on the last assistant message) and in the
  // session telemetry; the in-flight estimate must then stand down.
  const messages = [
    msg(
      'assistant',
      [
        { type: 'text', text: 'y'.repeat(400) },
        { type: 'usage', contextTokens: 120 },
      ],
      1,
    ),
  ];
  assert.equal(liveContext(messages, true, { contextTokens: 120 })?.tokens, 120);
  // With only the previous turn's reading, the streaming reply is still added.
  const streaming = [msg('assistant', [{ type: 'text', text: 'y'.repeat(400) }])];
  assert.equal(liveContext(streaming, true, { contextTokens: 100 })?.tokens, 200);
});

test('a compaction in flight is visible to the composer, and gone once it lands', () => {
  // The session is `working` with no turn streaming during a compaction, so the
  // transcript is the only honest source for "this is compacting right now".
  assert.equal(compactionInFlight([]), false);
  assert.equal(
    compactionInFlight([msg('assistant', [{ type: 'text', text: 'hi' }])]),
    false,
    'no compaction at all',
  );
  assert.equal(
    compactionInFlight([
      msg('assistant', [{ type: 'text', text: 'hi' }]),
      msg('assistant', [{ type: 'compaction', status: 'started' }], 2),
    ]),
    true,
  );
  assert.equal(
    compactionInFlight([
      msg('assistant', [
        { type: 'compaction', status: 'started' },
        { type: 'text', text: 'meanwhile' },
        { type: 'compaction', status: 'completed', tokensAfter: 100 },
      ]),
    ]),
    false,
    'the newest compaction decides: a later completed one ends the state',
  );
});

test('the streaming estimate counts only the tail after the newest usage block', () => {
  const afterUsage = [
    msg(
      'assistant',
      [
        { type: 'usage', contextTokens: 100 },
        { type: 'text', text: 'x'.repeat(400) },
      ],
      1,
    ),
  ];
  assert.equal(inFlightTokens(afterUsage), 100, 'post-usage text is the unmeasured tail');

  const afterLastUsage = [
    msg(
      'assistant',
      [
        { type: 'usage', contextTokens: 100 },
        { type: 'text', text: 'x'.repeat(400) },
        { type: 'usage', contextTokens: 200 },
        { type: 'thinking', text: 'y'.repeat(40) },
      ],
      1,
    ),
  ];
  assert.equal(inFlightTokens(afterLastUsage), 10, 'only blocks after the LAST usage block count');
});

test('liveContext refuses a previous model window from the transcript after setModel', () => {
  const oldModelUsage: Message[] = [
    {
      ...msg('assistant', [{ type: 'usage', contextTokens: 44_000, contextWindow: 200_000 }], 1),
      model: 'old-200k-model',
    },
  ];
  assert.deepEqual(
    liveContext(oldModelUsage, false, { contextTokens: 44_000 }, { activeModel: 'new-1m-model' }),
    { tokens: 44_000 },
    'the previous model’s 200k denominator is not resurrected',
  );

  // Even without a model stamp on the transcript block, an explicitly
  // invalidated window is never backfilled from transcript history.
  const unmodeled: Message[] = [
    msg('assistant', [{ type: 'usage', contextTokens: 44_000, contextWindow: 200_000 }], 1),
  ];
  assert.deepEqual(liveContext(unmodeled, false, { contextTokens: 44_000 }, { windowInvalidated: true }), {
    tokens: 44_000,
  });

  assert.deepEqual(
    liveContext(
      oldModelUsage,
      false,
      { contextTokens: 44_000, contextWindow: 1_000_000 },
      { activeModel: 'new-1m-model' },
    ),
    { tokens: 44_000, contextWindow: 1_000_000 },
    'the new model’s reported window is used as soon as it lands',
  );
});

test('a known window with no measured tokens streams live turn-1 progress', () => {
  const streaming = [msg('assistant', [{ type: 'text', text: 'y'.repeat(400) }])];
  assert.deepEqual(liveContext(streaming, true, { contextWindow: 1_000_000 }), {
    tokens: 100,
    contextWindow: 1_000_000,
  });
  assert.deepEqual(
    liveContext(streaming, false, { contextWindow: 1_000_000 }),
    { contextWindow: 1_000_000 },
    'idle with no token count stays unknown, never zero',
  );
});

test('measuredContext ignores usage stamped with a different model', () => {
  const messages: Message[] = [
    {
      ...msg('assistant', [{ type: 'usage', contextTokens: 1_000, contextWindow: 1_000_000 }], 1),
      model: 'new-1m-model',
    },
    {
      ...msg('assistant', [{ type: 'usage', contextTokens: 44_000, contextWindow: 200_000 }], 2),
      model: 'old-200k-model',
    },
  ];
  assert.deepEqual(measuredContext(messages, 'new-1m-model'), {
    tokens: 1_000,
    contextWindow: 1_000_000,
  });
});

test('measuredContext uses tokensAfter from a completed compaction while keeping contextWindow', () => {
  const messages = [
    msg('assistant', [{ type: 'usage', contextTokens: 64_000, contextWindow: 200_000 }], 1),
    msg(
      'assistant',
      [{ type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 }],
      2,
    ),
  ];
  assert.deepEqual(measuredContext(messages), { tokens: 18_500, contextWindow: 200_000 });
});

test('a completed compaction without counts masks older usage tokens but keeps the window', () => {
  // The harness reported no fresh reading with the compaction, so every token
  // figure before it describes the pre-compaction context: resurrecting the
  // newest usage block would show the old size as the current one.
  const messages = [
    msg('assistant', [{ type: 'usage', contextTokens: 64_000, contextWindow: 200_000 }], 1),
    msg('assistant', [{ type: 'compaction', status: 'completed' }], 2),
  ];
  assert.deepEqual(measuredContext(messages), { contextWindow: 200_000 });
  assert.deepEqual(liveContext(messages, false, { contextWindow: 200_000 }), { contextWindow: 200_000 });

  // …and that state renders as unknown usage in the meter, not "0%": the
  // reading only becomes a percentage again when the next turn reports one.
  assert.equal(
    contextDisplay(liveContext(messages, false, { contextWindow: 200_000 })).compactLabel,
    '— / 200k',
  );
  const refilled = liveContext(messages, false, { contextTokens: 34_000, contextWindow: 200_000 });
  assert.equal(contextDisplay(refilled).compactLabel, '17% / 200k');
});

test('a failed compaction does not mask the last reading', () => {
  const messages = [
    msg('assistant', [{ type: 'usage', contextTokens: 64_000, contextWindow: 200_000 }], 1),
    msg('assistant', [{ type: 'compaction', status: 'failed' }], 2),
  ];
  assert.deepEqual(measuredContext(messages), { tokens: 64_000, contextWindow: 200_000 });
});

const percentOf = (reading: Parameters<typeof completeReading>[0], messages: Message[], loaded = true) =>
  contextDisplay(completeReading(reading, messages, loaded)).percentLabel;

test('an empty conversation is 0%, with or without a known window', () => {
  assert.equal(percentOf(null, []), '0%');
  assert.equal(percentOf({ contextWindow: 200_000 }, []), '0%');
  assert.equal(percentOf({ contextWindow: 200_000 }, [], false), '—', 'still loading');
});

test('history with no reported count is estimated from the transcript and marked', () => {
  const history = [msg('user', [{ type: 'text', text: 'a'.repeat(4_000) }])];
  assert.equal(percentOf({ contextWindow: 10_000 }, history), '~10%');
  assert.equal(percentOf(null, history), '—', 'no window, nothing to divide by');
  assert.equal(percentOf({ tokens: 5_000, contextWindow: 10_000 }, history), '50%');
});

test('the estimate counts tool results and stops at the last compaction', () => {
  const call = { type: 'tool_call', id: 't', name: 'read', status: 'ok', result: 'r'.repeat(400) } as Block;
  const compacted = { type: 'compaction', status: 'completed' } as Block;
  const before = msg('user', [{ type: 'text', text: 'x'.repeat(9_000) }]);
  assert.ok(estimateTranscript([msg('assistant', [call])]) >= 100);
  assert.equal(estimateTranscript([before, msg('assistant', [compacted])]), 0);
});

test('property: a completed reading is always a percentage between 0 and 100', async () => {
  await fc.assert(
    fc.property(
      fc.option(fc.nat(), { nil: undefined }),
      fc.option(fc.integer({ min: 1 }), { nil: undefined }),
      fc.array(fc.string(), { maxLength: 5 }),
      (tokens, contextWindow, texts) => {
        const reading = {
          ...(tokens === undefined ? {} : { tokens }),
          ...(contextWindow === undefined ? {} : { contextWindow }),
        };
        const messages = texts.map((text) => msg('user', [{ type: 'text', text }]));
        const view = contextDisplay(completeReading(reading, messages, true));
        assert.ok(view.fillPercent >= 0 && view.fillPercent <= 100);
        assert.match(view.percentLabel, /^(~?(100|\d{1,2})%|—)$/);
        if (contextWindow !== undefined) assert.ok(view.hasPercent);
      },
    ),
  );
});
