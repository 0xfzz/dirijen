/**
 * Claude Code quota usage WITHOUT a turn.
 *
 * The CLI's own `/usage` dialog reads `GET /api/oauth/usage` on claude.ai with
 * the signed-in subscription's bearer token — the same token the CLI keeps in
 * its credential store. This fetches that same endpoint, so the answer is the
 * account's plan windows (the short rolling window, the weekly caps) before
 * any prompt is sent.
 *
 * Two shapes are tolerated, because the endpoint has carried both: window
 * keys at the top level (`five_hour: {utilization, resets_at}` — utilization
 * is a PERCENT 0–100 here, unlike the 0–1 fraction on a turn's
 * `rate_limit_event`), and a `limits[]` array of labelled rows. Windows are
 * translated to core's neutral `QuotaWindow` here and nowhere else.
 */

import { join } from 'node:path';
import {
  epochMillis,
  get,
  num,
  obj,
  quotaStatus,
  quotaStatusForPercent,
  resolveHomeDir,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, QuotaWindow } from '@dirijen/protocol/adapter';
import { DirijenError } from '@dirijen/protocol/adapter';
import { CLAUDE_WINDOW_SECONDS } from './claude.ts';
import { claudeDescriptor } from './descriptor.ts';

const DEFAULT_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

/** Minimal fetch port accepted by the quota client (injectable for tests/hosts). */
export interface QuotaFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type QuotaFetch = (
  input: string,
  init: {
    headers: Record<string, string>;
    signal?: AbortSignal;
  },
) => Promise<QuotaFetchResponse>;

export interface ClaudeQuotaOptions {
  /** Override the usage endpoint (defaults to Anthropic's OAuth usage API). */
  endpoint?: string;
  /** Explicit fetch implementation; `ctx.fetch` is used when omitted. */
  fetchImpl?: QuotaFetch;
  /** Request timeout in milliseconds; 0 disables the timeout signal. */
  timeoutMs?: number;
  /** Optional AbortSignal overriding the default timeout signal. */
  signal?: AbortSignal;
}

function resolveFetch(ctx: AdapterCtx, opts: ClaudeQuotaOptions): QuotaFetch {
  const injected = opts.fetchImpl ?? ctx.fetch;
  if (typeof injected !== 'function') {
    throw new DirijenError(
      'ADAPTER_INVALID',
      'claude quota requires an injected fetch (AdapterCtx.fetch or fetchImpl)',
    );
  }
  return injected as QuotaFetch;
}

/** Keys that are not plan windows: opt-in credit spend, not an allowance. */
const SKIP_KEYS = new Set(['extra_usage']);

function windowFromEntry(label: string, entry: Record<string, unknown>): QuotaWindow | undefined {
  const utilization = num(entry['utilization']) ?? num(entry['percent']) ?? num(entry['usedPercent']);
  const usedPercent =
    utilization === undefined ? undefined : Math.round(Math.min(100, Math.max(0, utilization)));
  const resetsAt = epochMillis(entry['resets_at']) ?? epochMillis(entry['resetsAt']);
  const status = quotaStatus(entry['status']);
  if (usedPercent === undefined && resetsAt === undefined && status === undefined) return undefined;
  // hasOwn: a provider-supplied label like "constructor" must not resolve
  // through Object.prototype to a non-numeric windowSeconds.
  const windowSeconds = Object.hasOwn(CLAUDE_WINDOW_SECONDS, label)
    ? CLAUDE_WINDOW_SECONDS[label]
    : undefined;
  return {
    // The provider's own status wins, as it does on a turn's rate-limit line;
    // the percent only implies one when the provider stayed silent.
    status: status ?? quotaStatusForPercent(usedPercent),
    limitType: label,
    ...(windowSeconds !== undefined ? { windowSeconds } : {}),
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

/** One usage payload -> quota windows. Pure, so both endpoint shapes are testable. */
export function quotaWindowsFromUsage(payload: unknown): QuotaWindow[] {
  const root = obj(payload);
  if (root === undefined) return [];
  const windows: QuotaWindow[] = [];

  // Newer shape: labelled rows.
  const limits = Array.isArray(root['limits']) ? root['limits'] : [];
  for (const row of limits) {
    const entry = obj(row);
    if (entry === undefined) continue;
    const label = str(entry['kind']) ?? str(entry['group']) ?? str(entry['name']) ?? str(entry['limitType']);
    if (label === undefined) continue;
    const window = windowFromEntry(label, entry);
    if (window !== undefined) windows.push(window);
  }
  if (windows.length > 0) return windows;

  // Classic shape: window keys (top level, or nested under `rate_limits`).
  const source = obj(root['rate_limits']) ?? root;
  for (const [key, raw] of Object.entries(source)) {
    if (SKIP_KEYS.has(key)) continue;
    const entry = obj(raw);
    if (entry === undefined) continue;
    const window = windowFromEntry(key, entry);
    if (window !== undefined) windows.push(window);
  }
  return windows;
}

/**
 * The subscription bearer token, the way the CLI itself keeps it: an explicit
 * `CLAUDE_CODE_OAUTH_TOKEN`, else the credential store under the config dir.
 * API-key auth has no plan windows to read, so it simply yields no token.
 */
async function accessToken(
  env: Record<string, string> | undefined,
  ctx: AdapterCtx,
): Promise<string | undefined> {
  // Every read goes through the injected ctx: caller env overrides the host's
  // env, and credentials are read through ctx.fs (never host env/host fs).
  const fromCtx = ctx.env();
  if (env?.['CLAUDE_CODE_OAUTH_TOKEN']) return env['CLAUDE_CODE_OAUTH_TOKEN'];

  // An explicitly isolated config dir names the account: its credential file
  // is that account's token. The shell's exported token belongs to whatever
  // profile the shell happens to use, so it must never outrank the isolated
  // profile's own store (multi-profile setups would read the wrong account).
  const isolatedConfigDir = env?.[claudeDescriptor.configDir.envVar];
  if (isolatedConfigDir !== undefined && isolatedConfigDir !== '') {
    const fromFile = await tokenFromConfigDir(isolatedConfigDir, ctx);
    if (fromFile !== undefined) return fromFile;
    // A ctx token for the SAME dir is the same account; anything else is not.
    return fromCtx[claudeDescriptor.configDir.envVar] === isolatedConfigDir
      ? fromCtx['CLAUDE_CODE_OAUTH_TOKEN']
      : undefined;
  }

  const explicit = fromCtx['CLAUDE_CODE_OAUTH_TOKEN'];
  if (explicit) return explicit;
  const configDir =
    fromCtx[claudeDescriptor.configDir.envVar] ??
    join(resolveHomeDir({ ...fromCtx, ...env }, ctx.homeDir()), claudeDescriptor.configDir.defaultSubpath);
  return tokenFromConfigDir(configDir, ctx);
}

async function tokenFromConfigDir(configDir: string, ctx: AdapterCtx): Promise<string | undefined> {
  try {
    const path = join(configDir, claudeDescriptor.configDir.credentialsFile);
    const text = await ctx.fs.readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(text);
    const token = str(get(obj(parsed), 'claudeAiOauth', 'accessToken'));
    return token === undefined || token === '' ? undefined : token;
  } catch {
    return undefined;
  }
}

/** Fetch the account's quota windows. `[]` when not signed in / not a subscription. */
export async function fetchClaudeQuota(
  env?: Record<string, string>,
  ctx?: AdapterCtx,
  opts: ClaudeQuotaOptions = {},
): Promise<QuotaWindow[]> {
  const runtime = ctx ?? createCtx({ quiet: true });
  const token = await accessToken(env, runtime);
  if (token === undefined) return [];
  const timeoutMs = opts.timeoutMs ?? claudeDescriptor.timeouts.quotaMs;
  const signal: AbortSignal | undefined =
    opts.signal ?? (timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
  const response = await resolveFetch(runtime, opts)(opts.endpoint ?? DEFAULT_USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01' },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new DirijenError('ADAPTER_FAILED', `claude usage endpoint answered ${response.status}`);
  }
  return quotaWindowsFromUsage(await response.json());
}
