/** Wire contract between the plugin's server routes and its dialog. */

export const PLUGIN_ID = 'pull-request';
export const API_BASE = `/api/plugins/${PLUGIN_ID}`;

export const PULL_REQUEST_LIMITS = {
  refChars: 255,
  titleChars: 256,
  bodyChars: 16_000,
} as const;

/**
 * Whether `value` is a well-formed branch name that no command can read as an
 * option (stricter than `git check-ref-format --branch`).
 */
export function isSafeRef(value: string): boolean {
  if (value === '' || value === '@' || value.length > PULL_REQUEST_LIMITS.refChars) return false;
  const blank = [...value].some((char) => char <= ' ' || char === '\u007f');
  if (blank || /[~^:?*[\\]|\.\.|@\{|\/\//.test(value)) return false;
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')) {
    return false;
  }
  return value.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

export type UnavailableReason =
  | 'gh-missing'
  | 'gh-signed-out'
  | 'not-a-repository'
  | 'detached-head'
  | 'unsupported-remote'
  | 'same-branch'
  | 'invalid'
  | 'changed'
  | 'failed';

export interface Unavailable {
  readonly state: 'unavailable';
  readonly reason: UnavailableReason;
  readonly message: string;
}

/** What the user confirms. The host refuses to create anything that no longer matches it. */
export interface PullRequestSubmission {
  /** `host/owner/name` of the repository that receives the pull request. */
  readonly repository: string;
  readonly base: string;
  /** Branch, or `owner:branch` when it lives in a fork. */
  readonly head: string;
  readonly headSha: string;
  readonly title: string;
  readonly body: string;
}

export interface PullRequestDraft extends PullRequestSubmission {
  readonly state: 'ok';
  /** Remote and branch the confirmed commit is pushed to before the request is opened. */
  readonly remote: string;
  readonly branch: string;
  readonly uncommittedChanges: boolean;
}

export type DraftOutcome = PullRequestDraft | Unavailable;

export type CreateOutcome = { readonly state: 'ok'; readonly url: string } | Unavailable;

export type CheckState = 'passed' | 'failed' | 'pending' | 'skipped';

export interface PullRequestCheck {
  readonly name: string;
  readonly state: CheckState;
  readonly url?: string | undefined;
}

export interface PullRequestSummary {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  readonly base: string;
  readonly checks: readonly PullRequestCheck[];
}

export type ChecksOutcome =
  | { readonly state: 'ok'; readonly pullRequest: PullRequestSummary | null }
  | Unavailable;
