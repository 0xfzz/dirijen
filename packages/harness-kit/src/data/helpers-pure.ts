/**
 * Pure data helpers with no host bindings.
 *
 * No `node:*`, no `@dirijen/platform`, no `process`, and no filesystem access:
 * callers inject env, home, and other host values. `helpers.ts` re-exports these
 * together with the default host bindings for the public package surface.
 */
import { DirijenError, type FailureClass, type Question, type QuotaWindow } from '@dirijen/protocol/adapter';
import { isRecord, num } from './get.ts';

export type EnvRecord = Record<string, string | undefined>;

/** Merge an env record with caller overrides, dropping undefined overrides. */
export function mergeEnv(base: EnvRecord, callerEnv?: EnvRecord): EnvRecord {
  const merged: EnvRecord = { ...base };
  if (!callerEnv) return merged;
  for (const [key, value] of Object.entries(callerEnv)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** Resolve a home directory from injected env or an explicit fallback, without OS defaults. */
export function resolveHomeDirFromEnv(env?: EnvRecord, homeDir?: string): string | undefined {
  const fromEnv = env?.['HOME']?.trim()
    ? env['HOME']
    : env?.['USERPROFILE']?.trim()
      ? env['USERPROFILE']
      : undefined;
  if (fromEnv !== undefined) return fromEnv;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return undefined;
}

const TOKEN_LIKE_RE = /^(?:sk-|rk-|pk-|ak-|AIza|ghp_|gho_|github_pat_|xox[baprs]-|ya29\.|Bearer\s+)/i;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, 'g');

/**
 * Sanitize an account/provider label before surfacing it in AuthState or UI:
 * strip ANSI escapes, collapse whitespace, cap length, and reject token-like values.
 */
export function sanitizeAuthLabel(raw: string | undefined, maxLen = 80): string | undefined {
  if (!raw) return undefined;
  const stripped = raw.replace(ANSI_ESCAPE_RE, '').replace(/\s+/g, ' ').trim();
  if (!stripped) return undefined;
  if (TOKEN_LIKE_RE.test(stripped)) return undefined;
  if (stripped.length >= 40 && !/[\s@.]/.test(stripped)) return undefined;
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 3)}...` : stripped;
}

/** Extract joined text from either a plain string or an array of `{ type: 'text', text }` blocks. */
export function extractTextBlocks(blocks: unknown, separator = '\n'): string | undefined {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
}

export interface TruncateOptions {
  readonly ellipsis?: string;
  /** When the suffix itself would exceed `maxLen`, prefer a plain prefix (session titles). */
  readonly preferPrefixWhenTight?: boolean;
}

/** Cap text at `maxLen` characters, optionally ending the cut with an ellipsis. */
export function truncateText(text: string, maxLen: number, opts: TruncateOptions = {}): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  const suffix = opts.ellipsis ?? '…';
  if (maxLen <= suffix.length) {
    return opts.preferPrefixWhenTight === true ? text.slice(0, maxLen) : suffix.slice(0, maxLen);
  }
  return `${text.slice(0, maxLen - suffix.length)}${suffix}`;
}

/** Collapse whitespace and cap a session title at `maxLen` characters (default 80) with `...`. */
export function truncateSessionTitle(text: string | undefined, maxLen = 80): string | undefined {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ');
  if (normalized === '') return undefined;
  return truncateText(normalized, maxLen, { ellipsis: '...', preferPrefixWhenTight: true });
}

/**
 * A provider reset time -> epoch milliseconds.
 *
 * Providers spell the same instant three ways: an ISO string, epoch seconds,
 * or epoch milliseconds. Anything else (or a non-positive number) is not a
 * reading and yields `undefined` rather than a guessed instant.
 */
export function epochMillis(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const seconds = num(value);
  return seconds === undefined || seconds <= 0 ? undefined : seconds > 1e11 ? seconds : seconds * 1000;
}

/** A provider-reported quota status, when it is one of the protocol's three. */
export function quotaStatus(value: unknown): QuotaWindow['status'] | undefined {
  return value === 'allowed' || value === 'warning' || value === 'rejected' ? value : undefined;
}

/** The quota status a used percent implies, when the provider reported none. */
export function quotaStatusForPercent(usedPercent: number | undefined): QuotaWindow['status'] {
  return usedPercent === undefined || usedPercent < 90
    ? 'allowed'
    : usedPercent >= 100
      ? 'rejected'
      : 'warning';
}

/** Classify a provider/CLI error message into a normalized `FailureClass`. */
export function classifyFailureMessage(message: string | undefined): FailureClass {
  if (!message) return 'provider_error';
  if (/rate[\s_-]*limit|429|too many requests/i.test(message)) return 'rate_limit';
  if (/usage|quota|credit|billing/i.test(message)) return 'usage_limit';
  if (/auth|unauthori|api[\s_-]*key|token|credential|login|401|403/i.test(message)) return 'auth';
  if (/network|econn|etimedout|socket|transport/i.test(message)) return 'transport_error';
  return 'provider_error';
}

/** Format a list of structured `Question` prompts and option labels into human-readable detail text. */
export function formatQuestionsDetail(questions: readonly Question[]): string {
  return questions
    .map((question) => {
      const opts = question.options?.map((option) => `  - ${option.label}`).join('\n');
      return opts ? `${question.prompt}\n${opts}` : question.prompt;
    })
    .join('\n');
}

const RESUME_ACCOUNT_MISMATCH_RE =
  /not found|no conversation|does not exist|unauthorized|forbidden|permission|different account|invalid session|unknown session|thread not found/i;

/**
 * Classify a missing/unauthorized native session resume failure with an
 * actionable cross-account hint, or `null` when the error is unrelated.
 */
export function classifyResumeError(message: string | undefined, nativeId?: string): DirijenError | null {
  if (!message || !RESUME_ACCOUNT_MISMATCH_RE.test(message)) return null;
  const target = nativeId ? ` '${nativeId}'` : '';
  return new DirijenError(
    'ADAPTER_FAILED',
    `Cannot resume conversation${target}: ${message}`,
    'This conversation belongs to another account or profile and cannot be resumed under the active credentials. Start a new session or switch back to the original account.',
  );
}
