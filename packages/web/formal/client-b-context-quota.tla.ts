/**
 * DIRECT — exercises `src/client/lib/context-usage.ts`, `src/client/lib/quota.ts`,
 * and `src/client/lib/live-values.ts`.
 *
 * State: `lastCase` selects one of 47 context/quota/live-label fixture
 * scenarios; `caseHolds` records the evaluated result in the action.
 * Bounds: fixed message/block fixtures, token numbers 0..1.25M, browser window
 * seconds 0..604800, percent boundaries 79/80/94/95, fixed clock now = 0.
 * Properties: measured context reads newest non-empty usage from the tail,
 * skips empty usage blocks and usage stamped with another model, treats
 * completed compaction tokensAfter as the fresh numerator while keeping the
 * window, and stops token resurrection across a completed compaction boundary
 * without counts; in-flight token estimates count assistant blocks only after
 * the newest usage block and ignore bookkeeping blocks; live context merges
 * usage over transcript, refuses transcript window backfill when the window was
 * invalidated, adds in-flight tokens while busy (even with only a known window)
 * and clamps to the window; compaction-in-flight reflects the newest
 * compaction block; token/usage formatting, percent/clamping levels, and display
 * labels (— vs percent vs used-only) match boundary cases; quota events merge
 * by `limitType|windowSeconds`, preserve status/undefined fields, ignore empty
 * reports, and merge duplicate readings; duration/label/reset/percent/level/
 * sorting/fill-class match their rules; live model/mode/effort labels prefer
 * selected then reported then declared default then "harness default", strip
 * provider namespaces, and resolve mode names.
 * Exclusions: React components, CSS rendering, actual `Date.now`, i18n locale
 * formatting, provider network behavior, incomplete streaming events.
 */
import type { Message, QuotaWindow, Session, Usage } from '@dirijen/web-sdk';
import {
  clampPercent,
  compactionInFlight,
  contextDisplay,
  contextLevel,
  estimateTokens,
  formatTokens,
  formatUsageSummary,
  inFlightTokens,
  liveContext,
  measuredContext,
  readingFromUsage,
} from '../src/client/lib/context-usage.ts';
import {
  declaredDefaultMode,
  displayModelName,
  HARNESS_DEFAULT_LABEL,
  liveEffortLabel,
  liveModeLabel,
  liveModelLabel,
} from '../src/client/lib/live-values.ts';
import {
  applyQuotaEvent,
  formatQuotaReset,
  formatUsedPercent,
  formatWindowDuration,
  isShortQuotaWindow,
  mergeQuotaWindows,
  quotaDisabled,
  quotaFillClass,
  quotaLabel,
  quotaLevel,
  quotaWindowKey,
  sortedQuota,
} from '../src/client/lib/quota.ts';

type QuotaCase =
  | 'tokens_estimate'
  | 'measured_newest_usage'
  | 'measured_skip_empty'
  | 'measured_compaction_tokens_after'
  | 'measured_compaction_boundary'
  | 'measured_compaction_keeps_window'
  | 'measured_non_completed_compaction'
  | 'reading_from_usage'
  | 'in_flight_empty_and_non_assistant'
  | 'in_flight_with_usage_stops'
  | 'in_flight_tail_after_usage'
  | 'in_flight_block_tokens'
  | 'measured_model_guard'
  | 'live_context_window_invalidated'
  | 'live_context_window_only_streaming'
  | 'live_context_usage_wins'
  | 'live_context_merge_window'
  | 'live_context_busy_adds_flight'
  | 'live_context_busy_clamped'
  | 'live_context_no_tokens'
  | 'live_context_empty'
  | 'compaction_in_flight'
  | 'context_levels'
  | 'format_tokens_cases'
  | 'usage_summary_cases'
  | 'context_display_cases'
  | 'quota_key_cases'
  | 'quota_event_empty'
  | 'quota_event_insert'
  | 'quota_event_partial_merge'
  | 'quota_event_status_override'
  | 'quota_event_new_window_append'
  | 'merge_quota_windows_dedupe'
  | 'window_duration_cases'
  | 'quota_label_cases'
  | 'used_percent_cases'
  | 'quota_reset_cases'
  | 'short_quota_cases'
  | 'quota_level_cases'
  | 'sorted_quota_cases'
  | 'quota_fill_class_cases'
  | 'display_model_name_cases'
  | 'live_model_label_cases'
  | 'live_mode_label_cases'
  | 'declared_default_mode_cases'
  | 'live_effort_label_cases';

let lastCase: QuotaCase | 'none' = 'none';
let caseHolds = true;

const msg = (role: string, blocks: unknown[]): Message =>
  ({ id: 'm', sessionId: 's1', role, seq: 1, at: 1, blocks }) as unknown as Message;

const usage = (value: Record<string, unknown>): Usage => value as unknown as Usage;
const windowOf = (value: Record<string, unknown>): QuotaWindow => value as unknown as QuotaWindow;

const evaluate = (id: QuotaCase): boolean => {
  if (id === 'tokens_estimate') {
    return estimateTokens('') === 0 && estimateTokens('abcd') === 1 && estimateTokens('hello world') === 3;
  }
  if (id === 'measured_newest_usage') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      msg('assistant', [{ type: 'usage', contextTokens: 20, contextWindow: 200 }]),
    ]);
    return reading?.tokens === 20 && reading?.contextWindow === 200;
  }
  if (id === 'measured_skip_empty') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      msg('assistant', [{ type: 'usage' }]),
    ]);
    const none = measuredContext([
      msg('assistant', [{ type: 'usage' }]),
      msg('assistant', [{ type: 'text', text: 'x' }]),
    ]);
    return reading?.tokens === 10 && reading?.contextWindow === 100 && none === null;
  }
  if (id === 'measured_compaction_tokens_after') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      msg('assistant', [{ type: 'compaction', status: 'completed', tokensAfter: 5 }]),
    ]);
    return reading?.tokens === 5 && reading?.contextWindow === 100;
  }
  if (id === 'measured_compaction_boundary') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      msg('assistant', [{ type: 'compaction', status: 'completed' }]),
    ]);
    return reading?.tokens === undefined && reading?.contextWindow === 100;
  }
  if (id === 'measured_compaction_keeps_window') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextWindow: 100 }]),
      msg('assistant', [{ type: 'compaction', status: 'completed' }]),
    ]);
    return reading?.tokens === undefined && reading?.contextWindow === 100;
  }
  if (id === 'measured_non_completed_compaction') {
    const reading = measuredContext([
      msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      msg('assistant', [{ type: 'compaction', status: 'started' }]),
    ]);
    return reading?.tokens === 10 && reading?.contextWindow === 100;
  }
  if (id === 'reading_from_usage') {
    const empty = readingFromUsage(undefined);
    const full = readingFromUsage(usage({ contextTokens: 5, contextWindow: 10 }));
    return Object.keys(empty).length === 0 && full.tokens === 5 && full.contextWindow === 10;
  }
  if (id === 'in_flight_empty_and_non_assistant') {
    return (
      inFlightTokens([]) === 0 && inFlightTokens([msg('user', [{ type: 'text', text: 'abcdefgh' }])]) === 0
    );
  }
  if (id === 'in_flight_with_usage_stops') {
    return (
      inFlightTokens([msg('assistant', [{ type: 'text', text: 'abcdefgh' }, { type: 'usage' }])]) === 0 &&
      inFlightTokens([msg('assistant', [{ type: 'usage' }, { type: 'text', text: 'abcdefgh' }])]) === 2
    );
  }
  if (id === 'in_flight_tail_after_usage') {
    const tail = inFlightTokens([
      msg('assistant', [
        { type: 'usage', contextTokens: 10 },
        { type: 'text', text: 'abcdefgh' },
      ]),
    ]);
    const afterLast = inFlightTokens([
      msg('assistant', [
        { type: 'usage', contextTokens: 10 },
        { type: 'text', text: 'abcdefgh' },
        { type: 'usage', contextTokens: 20 },
        { type: 'thinking', text: 'abcd' },
      ]),
    ]);
    return tail === 2 && afterLast === 1;
  }
  if (id === 'measured_model_guard') {
    const oldMsg = {
      ...msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }]),
      model: 'old',
    };
    const newMsg = {
      ...msg('assistant', [{ type: 'usage', contextTokens: 20, contextWindow: 200 }]),
      model: 'new',
    };
    const guarded = measuredContext([newMsg, oldMsg], 'new');
    const unguarded = measuredContext([newMsg, oldMsg]);
    return (
      guarded?.tokens === 20 &&
      guarded?.contextWindow === 200 &&
      unguarded?.tokens === 10 &&
      unguarded?.contextWindow === 100
    );
  }
  if (id === 'live_context_window_invalidated') {
    const old = [
      {
        ...msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 200_000 }]),
        model: 'old',
      },
    ];
    const foreign = liveContext(old, false, usage({ contextTokens: 10 }), { activeModel: 'new' });
    const invalidated = liveContext(
      [msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 200_000 }])],
      false,
      usage({ contextTokens: 10 }),
      { windowInvalidated: true },
    );
    const reported = liveContext(old, false, usage({ contextTokens: 10, contextWindow: 1_000_000 }), {
      activeModel: 'new',
    });
    return (
      foreign?.tokens === 10 &&
      foreign?.contextWindow === undefined &&
      invalidated?.tokens === 10 &&
      invalidated?.contextWindow === undefined &&
      reported?.tokens === 10 &&
      reported?.contextWindow === 1_000_000
    );
  }
  if (id === 'live_context_window_only_streaming') {
    const streaming = [msg('assistant', [{ type: 'text', text: 'abcdefgh' }])];
    const busy = liveContext(streaming, true, usage({ contextWindow: 100 }));
    const idle = liveContext(streaming, false, usage({ contextWindow: 100 }));
    return (
      busy?.tokens === 2 &&
      busy?.contextWindow === 100 &&
      idle?.tokens === undefined &&
      idle?.contextWindow === 100
    );
  }
  if (id === 'in_flight_block_tokens') {
    const simple = inFlightTokens([
      msg('assistant', [
        { type: 'text', text: 'abcdefgh' },
        { type: 'thinking', text: 'abcd' },
      ]),
    ]);
    const rich = inFlightTokens([
      msg('assistant', [
        { type: 'text', text: 'abcdefgh' },
        { type: 'thinking', text: 'abcd' },
        { type: 'tool_call', id: 't', name: 'read', status: 'pending' },
        { type: 'tool_call', id: 't2', name: 'read', status: 'pending', input: { a: 1 } },
        { type: 'notice' },
        { type: 'error' },
        { type: 'diff', path: 'a.ts' },
      ]),
    ]);
    return simple === 3 && rich > simple;
  }
  if (id === 'live_context_usage_wins') {
    const reading = liveContext(
      [msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }])],
      false,
      usage({ contextTokens: 20 }),
    );
    return reading?.tokens === 20 && reading?.contextWindow === 100;
  }
  if (id === 'live_context_merge_window') {
    const reading = liveContext(
      [msg('assistant', [{ type: 'usage', contextTokens: 10, contextWindow: 100 }])],
      false,
      usage({ contextWindow: 200 }),
    );
    return reading?.tokens === 10 && reading?.contextWindow === 200;
  }
  if (id === 'live_context_busy_adds_flight') {
    const busy = liveContext(
      [msg('assistant', [{ type: 'text', text: 'abcdefgh' }])],
      true,
      usage({ contextTokens: 10, contextWindow: 100 }),
    );
    const idle = liveContext(
      [msg('assistant', [{ type: 'text', text: 'abcdefgh' }])],
      false,
      usage({ contextTokens: 10, contextWindow: 100 }),
    );
    return busy?.tokens === 12 && idle?.tokens === 10 && busy?.contextWindow === 100;
  }
  if (id === 'live_context_busy_clamped') {
    const reading = liveContext(
      [msg('assistant', [{ type: 'text', text: 'abcdefghijklmnop' }])],
      true,
      usage({ contextTokens: 98, contextWindow: 100 }),
    );
    return reading?.tokens === 100;
  }
  if (id === 'live_context_no_tokens') {
    const reading = liveContext(
      [
        msg('assistant', [
          { type: 'text', text: 'abcdefgh' },
          { type: 'usage', contextWindow: 100 },
        ]),
      ],
      true,
      usage({ contextWindow: 100 }),
    );
    return reading?.tokens === undefined && reading?.contextWindow === 100;
  }
  if (id === 'live_context_empty') {
    return liveContext([], false) === null && liveContext([], true, usage({})) === null;
  }
  if (id === 'compaction_in_flight') {
    const started = compactionInFlight([msg('assistant', [{ type: 'compaction', status: 'started' }])]);
    const completed = compactionInFlight([
      msg('assistant', [{ type: 'compaction', status: 'started' }]),
      msg('assistant', [{ type: 'compaction', status: 'completed' }]),
    ]);
    const none = compactionInFlight([msg('assistant', [{ type: 'text', text: 'x' }])]);
    return started === true && completed === false && none === false;
  }
  if (id === 'context_levels') {
    return (
      clampPercent(Number.NaN) === 0 &&
      clampPercent(-5) === 0 &&
      clampPercent(150) === 100 &&
      clampPercent(42) === 42 &&
      contextLevel(79) === 'normal' &&
      contextLevel(80) === 'warning' &&
      contextLevel(94.9) === 'warning' &&
      contextLevel(95) === 'critical' &&
      contextLevel(100) === 'critical' &&
      contextLevel(Number.NaN) === 'normal'
    );
  }
  if (id === 'format_tokens_cases') {
    return (
      formatTokens(0) === '0' &&
      formatTokens(-5) === '0' &&
      formatTokens(Number.NaN) === '0' &&
      formatTokens(999) === '999' &&
      formatTokens(1500) === '1.5k' &&
      formatTokens(9999) === '10.0k' &&
      formatTokens(10000) === '10k' &&
      formatTokens(999999) === '1000k' &&
      formatTokens(1000000) === '1M' &&
      formatTokens(1200000) === '1.2M' &&
      formatTokens(1250000) === '1.3M'
    );
  }
  if (id === 'usage_summary_cases') {
    const full = formatUsageSummary(
      usage({
        inputTokens: 120,
        outputTokens: 30,
        cachedInputTokens: 10,
        cacheWriteTokens: 5,
        reasoningTokens: 12,
        contextTokens: 45000,
        contextWindow: 0,
        costUsd: 0.01234,
      }),
    );
    const onlyContext = formatUsageSummary(usage({ contextTokens: 100, contextWindow: 200 }));
    const none = formatUsageSummary(usage({ inputTokens: Number.NaN }));
    return (
      full === 'input 120 · output 30 · cached 10 · cache write 5 · reasoning 12 · context 45k · $0.0123' &&
      onlyContext === 'context 100 / 200' &&
      none === ''
    );
  }
  if (id === 'context_display_cases') {
    const empty = contextDisplay(null);
    const ratio = contextDisplay({ tokens: 45000, contextWindow: 200000 });
    const tokensOnly = contextDisplay({ tokens: 45000 });
    const windowOnly = contextDisplay({ contextWindow: 100000 });
    const critical = contextDisplay({ tokens: 95, contextWindow: 100 });
    const zero = contextDisplay({ tokens: 0 });
    const over = contextDisplay({ tokens: 200, contextWindow: 100 });
    const invalidWindow = contextDisplay({ tokens: 10, contextWindow: 0 });
    const nan = contextDisplay({ tokens: Number.NaN, contextWindow: Number.NaN });
    return (
      empty.percentLabel === '—' &&
      empty.tokensLabel === '—' &&
      empty.maxLabel === '—' &&
      empty.compactLabel === '— / —' &&
      empty.fillPercent === 0 &&
      empty.hasPercent === false &&
      empty.hasWindow === false &&
      empty.level === 'normal' &&
      ratio.percentLabel === '23%' &&
      ratio.tokensLabel === '45k' &&
      ratio.maxLabel === '200k' &&
      ratio.compactLabel === '23% / 200k' &&
      ratio.fillPercent === 22.5 &&
      ratio.hasPercent === true &&
      ratio.hasWindow === true &&
      ratio.level === 'normal' &&
      tokensOnly.percentLabel === '—' &&
      tokensOnly.tokensLabel === '45k' &&
      tokensOnly.maxLabel === '—' &&
      tokensOnly.compactLabel === '45k used' &&
      tokensOnly.hasPercent === false &&
      tokensOnly.hasWindow === false &&
      windowOnly.percentLabel === '—' &&
      windowOnly.tokensLabel === '—' &&
      windowOnly.maxLabel === '100k' &&
      windowOnly.compactLabel === '— / 100k' &&
      windowOnly.hasPercent === false &&
      windowOnly.hasWindow === true &&
      critical.percentLabel === '95%' &&
      critical.compactLabel === '95% / 100' &&
      critical.level === 'critical' &&
      zero.tokensLabel === '0' &&
      zero.percentLabel === '—' &&
      zero.compactLabel === '0 used' &&
      over.percentLabel === '100%' &&
      over.fillPercent === 100 &&
      over.level === 'critical' &&
      invalidWindow.tokensLabel === '10' &&
      invalidWindow.maxLabel === '—' &&
      invalidWindow.compactLabel === '10 used' &&
      nan.percentLabel === '—' &&
      nan.tokensLabel === '—' &&
      nan.maxLabel === '—' &&
      nan.compactLabel === '— / —'
    );
  }
  if (id === 'quota_key_cases') {
    return (
      quotaWindowKey(windowOf({ limitType: 'five_hour', windowSeconds: 18000 })) === 'five_hour|18000' &&
      quotaWindowKey(windowOf({})) === '|' &&
      quotaWindowKey(windowOf({ windowSeconds: 60 })) === '|60'
    );
  }
  if (id === 'quota_event_empty') {
    return (
      applyQuotaEvent([], windowOf({})) === null &&
      applyQuotaEvent(undefined, windowOf({ limitType: 'x' })) !== null
    );
  }
  if (id === 'quota_event_insert') {
    const next = applyQuotaEvent(
      undefined,
      windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 10 }),
    );
    return next !== null && next.length === 1 && next[0]?.status === 'allowed' && next[0]?.usedPercent === 10;
  }
  if (id === 'quota_event_partial_merge') {
    const existing = windowOf({
      limitType: 'five_hour',
      windowSeconds: 18000,
      usedPercent: 10,
      status: 'warning',
      resetsAt: 5,
    });
    const next = applyQuotaEvent(
      [existing],
      windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 20 }),
    );
    return (
      next !== null &&
      next.length === 1 &&
      next[0]?.usedPercent === 20 &&
      next[0]?.status === 'warning' &&
      next[0]?.resetsAt === 5 &&
      existing.usedPercent === 10 &&
      next[0] !== existing
    );
  }
  if (id === 'quota_event_status_override') {
    const next = applyQuotaEvent(
      [windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 10, status: 'warning' })],
      windowOf({ limitType: 'five_hour', windowSeconds: 18000, status: 'rejected' }),
    );
    return next?.[0]?.status === 'rejected' && next?.[0]?.usedPercent === 10;
  }
  if (id === 'quota_event_new_window_append') {
    const first = windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 10 });
    const second = windowOf({ limitType: 'seven_day', windowSeconds: 604800, usedPercent: 5 });
    const next = applyQuotaEvent([first], second);
    return (
      next !== null &&
      next.length === 2 &&
      next[0]?.limitType === 'five_hour' &&
      next[1]?.limitType === 'seven_day'
    );
  }
  if (id === 'merge_quota_windows_dedupe') {
    const merged = mergeQuotaWindows([
      windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 10, status: 'warning' }),
      windowOf({ limitType: 'seven_day', windowSeconds: 604800, usedPercent: 5 }),
      windowOf({ limitType: 'five_hour', windowSeconds: 18000, usedPercent: 20 }),
    ]);
    return (
      merged.length === 2 &&
      merged[0]?.usedPercent === 20 &&
      merged[0]?.status === 'warning' &&
      merged[1]?.limitType === 'seven_day' &&
      mergeQuotaWindows([]).length === 0
    );
  }
  if (id === 'window_duration_cases') {
    return (
      formatWindowDuration(0) === '' &&
      formatWindowDuration(Number.NaN) === '' &&
      formatWindowDuration(-5) === '' &&
      formatWindowDuration(3600) === '1-hour' &&
      formatWindowDuration(7200) === '2-hour' &&
      formatWindowDuration(86400) === '1-day' &&
      formatWindowDuration(604800) === '7-day' &&
      formatWindowDuration(5400) === '90-minute' &&
      formatWindowDuration(45) === '45-second' &&
      formatWindowDuration(90000) === '25-hour'
    );
  }
  if (id === 'quota_label_cases') {
    return (
      quotaLabel(windowOf({ limitType: 'five_hour', windowSeconds: 18000 })) === 'Five-hour' &&
      quotaLabel(windowOf({ limitType: 'seven_day_opus', windowSeconds: 604800 })) === 'Seven-day opus' &&
      quotaLabel(windowOf({ limitType: 'Gemini Models weekly' })) === 'Gemini Models weekly' &&
      quotaLabel(windowOf({ limitType: 'primary', windowSeconds: 18000 })) === '5-hour window' &&
      quotaLabel(windowOf({ limitType: 'secondary' })) === 'Quota' &&
      quotaLabel(windowOf({ limitType: '', windowSeconds: 604800 })) === '7-day window' &&
      quotaLabel(windowOf({})) === 'Quota'
    );
  }
  if (id === 'used_percent_cases') {
    return (
      formatUsedPercent(82) === '82%' &&
      formatUsedPercent(82.5) === '82.5%' &&
      formatUsedPercent(-5) === '0%' &&
      formatUsedPercent(150) === '100%' &&
      formatUsedPercent(Number.NaN) === '0%'
    );
  }
  if (id === 'quota_reset_cases') {
    return (
      formatQuotaReset(undefined, 0) === '' &&
      formatQuotaReset(Number.NaN, 0) === '' &&
      formatQuotaReset(0, 0) === 'Reset due' &&
      formatQuotaReset(1000, 0) === 'Resets in 1s' &&
      formatQuotaReset(90000, 0) === 'Resets in 1m' &&
      formatQuotaReset(3600000, 0) === 'Resets in 1h 0m' &&
      formatQuotaReset(90000000, 0) === 'Resets in 1d 1h 0m' &&
      formatQuotaReset(608460000, 0) === 'Resets in 7d 1h 1m' &&
      formatQuotaReset(59000, 0) === 'Resets in 59s'
    );
  }
  if (id === 'short_quota_cases') {
    return (
      isShortQuotaWindow(windowOf({ windowSeconds: 21600 })) === true &&
      isShortQuotaWindow(windowOf({ windowSeconds: 21601 })) === false &&
      isShortQuotaWindow(windowOf({ windowSeconds: 0 })) === false &&
      isShortQuotaWindow(windowOf({})) === false &&
      isShortQuotaWindow(windowOf({ windowSeconds: -1 })) === false
    );
  }
  if (id === 'quota_level_cases') {
    return (
      quotaLevel(windowOf({ disabled: true, status: 'rejected', usedPercent: 100 })) === 'normal' &&
      quotaLevel(windowOf({ usedPercent: 80 })) === 'warning' &&
      quotaLevel(windowOf({ usedPercent: 95 })) === 'critical' &&
      quotaLevel(windowOf({ status: 'rejected', usedPercent: 10 })) === 'critical' &&
      quotaLevel(windowOf({ status: 'warning', usedPercent: 10 })) === 'warning' &&
      quotaLevel(windowOf({ status: 'allowed', usedPercent: 95 })) === 'critical' &&
      quotaLevel(windowOf({ status: 'allowed' })) === 'normal'
    );
  }
  if (id === 'sorted_quota_cases') {
    const a = windowOf({ limitType: 'five_live', windowSeconds: 18000, usedPercent: 50 });
    const b = windowOf({ limitType: 'five_disabled', windowSeconds: 18000, usedPercent: 90, disabled: true });
    const c = windowOf({ limitType: 'seven_c', windowSeconds: 604800, usedPercent: 20 });
    const d = windowOf({ limitType: 'unknown', usedPercent: 10 });
    const e = windowOf({ limitType: 'seven_e', windowSeconds: 604800, usedPercent: 60 });
    const sorted = sortedQuota([c, d, b, e, a]);
    return (
      sorted.map((w) => w.limitType).join(',') === 'five_live,five_disabled,seven_e,seven_c,unknown' &&
      a.usedPercent === 50
    );
  }
  if (id === 'quota_fill_class_cases') {
    return (
      quotaFillClass('critical') === 'bg-destructive' &&
      quotaFillClass('warning') === 'bg-warning' &&
      quotaFillClass('normal') === 'bg-foreground/60' &&
      quotaDisabled(windowOf({ disabled: true })) === true &&
      quotaDisabled(windowOf({})) === false
    );
  }
  if (id === 'display_model_name_cases') {
    return (
      displayModelName('vendor/model-x') === 'model-x' &&
      displayModelName('model') === 'model' &&
      displayModelName('vendor/') === 'vendor/' &&
      displayModelName('a/b/c') === 'c' &&
      displayModelName('') === ''
    );
  }
  if (id === 'live_model_label_cases') {
    const both = { model: 'm1', activeModel: 'm2' } as unknown as Session;
    const active = { activeModel: 'm2' } as unknown as Session;
    return (
      liveModelLabel(both, 'd') === 'm1' &&
      liveModelLabel(active, 'd') === 'm2' &&
      liveModelLabel({} as Session, 'd') === 'd' &&
      liveModelLabel(undefined) === HARNESS_DEFAULT_LABEL &&
      liveModelLabel({ model: '', activeModel: 'a' } as unknown as Session) === 'a'
    );
  }
  if (id === 'live_mode_label_cases') {
    const modes = [
      { id: 'ask', name: 'Ask Mode' },
      { id: 'bypass', name: 'Bypass' },
    ] as unknown as Session['availableModes'];
    const session = {
      permissionMode: 'ask',
      modeCurrent: 'bypass',
      availableModes: modes,
    } as unknown as Session;
    const reported = { modeCurrent: 'x', availableModes: modes } as unknown as Session;
    const noModes = { availableModes: modes } as unknown as Session;
    const bare = {} as Session;
    return (
      liveModeLabel(session) === 'Ask Mode' &&
      liveModeLabel(reported) === 'x' &&
      liveModeLabel(noModes) === 'Bypass' &&
      liveModeLabel(bare, 'd') === 'd' &&
      liveModeLabel(undefined) === HARNESS_DEFAULT_LABEL &&
      liveModeLabel({ permissionMode: 'unknown', availableModes: [] } as unknown as Session) === 'unknown'
    );
  }
  if (id === 'declared_default_mode_cases') {
    const modes = [
      { id: 'custom', name: 'Custom' },
      { id: 'ask', name: 'Ask' },
      { id: 'bypass' },
    ] as unknown as Parameters<typeof declaredDefaultMode>[0];
    return (
      declaredDefaultMode(undefined) === undefined &&
      declaredDefaultMode([]) === undefined &&
      declaredDefaultMode(modes) === 'bypass' &&
      declaredDefaultMode([{ id: 'ask', name: 'Ask' }] as unknown as Parameters<
        typeof declaredDefaultMode
      >[0]) === 'Ask' &&
      declaredDefaultMode([{ id: 'x', name: 'X' }] as unknown as Parameters<
        typeof declaredDefaultMode
      >[0]) === 'X' &&
      declaredDefaultMode([{ id: 'x' }] as unknown as Parameters<typeof declaredDefaultMode>[0]) === 'x'
    );
  }
  if (id === 'live_effort_label_cases') {
    const session = {
      effort: 'high',
      activeEffort: 'low',
      availableEfforts: [{ id: 'high', name: 'High Effort' }],
    } as unknown as Session;
    const reported = {
      activeEffort: 'low',
      availableEfforts: [{ id: 'high', name: 'High Effort' }],
    } as unknown as Session;
    const noList = { effort: 'high' } as unknown as Session;
    return (
      liveEffortLabel(session) === 'High Effort' &&
      liveEffortLabel(reported) === 'low' &&
      liveEffortLabel(noList) === 'high' &&
      liveEffortLabel({} as Session) === HARNESS_DEFAULT_LABEL &&
      liveEffortLabel(undefined) === HARNESS_DEFAULT_LABEL
    );
  }
  return false;
};

export const checkQuotaCase = (id: QuotaCase) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const quotaCasesHold = () => lastCase === 'none' || caseHolds;
