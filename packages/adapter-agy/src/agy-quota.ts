/**
 * Antigravity quota usage WITHOUT a turn.
 *
 * `agy usage --json` prints the account's quota groups and buckets — the same
 * figures its own "Models & Usage" panel shows: within each model group a
 * weekly limit and a five-hour limit, each as a remaining fraction with a
 * reset time. A bucket the account cannot currently use (the five-hour limit
 * while the weekly one is spent, for instance) is marked disabled: it stays
 * in the reading, flagged `disabled` and carrying no percent, because its
 * remaining fraction (a nominal full bucket) is not a measurement. Clients
 * show it as not in effect rather than dropping the window altogether.
 */

import {
  createCoreCliRunner,
  epochMillis,
  get,
  num,
  obj,
  quotaStatusForPercent,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, QuotaWindow } from '@dirijen/protocol/adapter';
import { agyDescriptor } from './descriptor.ts';

/**
 * Fixed durations only. A "monthly" bucket is a calendar month, not a fixed
 * number of seconds, so it keeps its label and no invented duration.
 */
const WINDOW_SECONDS: Readonly<Record<string, number>> = {
  '5h': 5 * 60 * 60,
  five_hour: 5 * 60 * 60,
  daily: 24 * 60 * 60,
  weekly: 7 * 24 * 60 * 60,
};

/** One `agy usage --json` payload -> quota windows. Pure, so fixtures can pin it. */
export function quotaWindowsFromAgyUsage(payload: unknown): QuotaWindow[] {
  const groups = get(obj(payload), 'command', 'data', 'groups') ?? get(obj(payload), 'groups');
  if (!Array.isArray(groups)) return [];
  const windows: QuotaWindow[] = [];
  for (const rawGroup of groups) {
    const group = obj(rawGroup);
    if (group === undefined) continue;
    const groupName = str(group['name']);
    const buckets = Array.isArray(group['buckets']) ? group['buckets'] : [];
    for (const rawBucket of buckets) {
      const bucket = obj(rawBucket);
      if (bucket === undefined) continue;
      const windowName = str(bucket['window']);
      // hasOwn: a provider-supplied window name like "constructor" must not
      // resolve through Object.prototype to a non-numeric windowSeconds.
      const windowSeconds =
        windowName !== undefined && Object.hasOwn(WINDOW_SECONDS, windowName)
          ? WINDOW_SECONDS[windowName]
          : undefined;
      const base = {
        limitType: [groupName, windowName].filter(Boolean).join(' ') || str(bucket['id']) || 'quota',
        ...(windowSeconds !== undefined ? { windowSeconds } : {}),
      };
      if (bucket['disabled'] === true) {
        // Not in effect right now: no percent (the bucket's nominal full
        // fraction would read as "nothing used", which is not a measurement).
        windows.push({ status: 'allowed', ...base, disabled: true });
        continue;
      }
      const remaining = num(bucket['remaining_fraction']) ?? num(bucket['remainingFraction']);
      if (remaining === undefined) continue;
      const usedPercent = Math.round(Math.min(100, Math.max(0, (1 - remaining) * 100)));
      const resetsAt =
        epochMillis(bucket['reset_time']) ??
        epochMillis(bucket['resetTime']) ??
        epochMillis(bucket['resetsAt']);
      windows.push({
        status: quotaStatusForPercent(usedPercent),
        ...base,
        usedPercent,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  return windows;
}

export interface AgyQuotaOptions {
  ctx?: AdapterCtx;
  binary?: string;
  appDataDir?: string;
  env?: Record<string, string>;
}

/** `agy usage --json` -> quota windows. `[]` when the CLI cannot answer. */
export async function readAgyQuota(opts: AgyQuotaOptions = {}): Promise<QuotaWindow[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const run = createCoreCliRunner(ctx);
  try {
    const args = ['usage', '--json'];
    const appDataDir = opts.appDataDir?.trim();
    if (appDataDir) args.push(agyDescriptor.appDataDirFlag, appDataDir);
    const { exitCode, stdout } = await run(opts.binary ?? agyDescriptor.binary, args, {
      ...(opts.env === undefined ? {} : { env: opts.env }),
      timeoutMs: agyDescriptor.timeouts.quotaMs,
    });
    if (exitCode !== 0) return [];
    return quotaWindowsFromAgyUsage(JSON.parse(stdout) as unknown);
  } catch {
    return [];
  }
}
