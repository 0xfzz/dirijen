/** Pure decoding of remote URLs and `gh --json` output. */

import { isRecord } from '@dirijen/web-sdk';
import type { CheckState, PullRequestCheck, PullRequestSummary } from './shared.ts';

export interface RepositoryRef {
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

// No part may start with `-`: these values become command arguments.
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;

export function repositoryRef(host: string, owner: string, name: string): RepositoryRef | undefined {
  const bare = name.replace(/\.git$/, '');
  const segments = [owner, bare];
  if (!HOST.test(host) || !segments.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..')) {
    return undefined;
  }
  return { host, owner, name: bare };
}

/** `host/owner/name`, the form `gh --repo` accepts for any GitHub host. */
export function repositoryId(ref: RepositoryRef): string {
  return `${ref.host}/${ref.owner}/${ref.name}`;
}

/** Accept `https://`, `ssh://`, and `user@host:owner/name` remotes. */
export function parseRemoteUrl(url: string): RepositoryRef | undefined {
  const value = url.trim();
  const match =
    /^(?:https?|ssh):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)\/?$/i.exec(value) ??
    /^(?:[^@/:]+@)?([^/:]{2,}):\/?([^/:]+)\/([^/]+?)\/?$/.exec(value);
  if (match === null) return undefined;
  const [, host = '', owner = '', name = ''] = match;
  return repositoryRef(host, owner, name);
}

/** Strip `user:token@` from URLs before command output reaches the browser or logs. */
export function redactCredentials(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1');
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function httpsUrl(value: unknown): string | undefined {
  const url = text(value).trim();
  return /^https:\/\/\S+$/.test(url) ? url : undefined;
}

export interface RepositoryInfo {
  readonly defaultBranch: string;
  /** Set when the repository is a fork: pull requests go to the parent. */
  readonly parent: { readonly owner: string; readonly name: string } | undefined;
}

export function decodeRepository(raw: unknown): RepositoryInfo | undefined {
  if (!isRecord(raw) || !isRecord(raw['defaultBranchRef'])) return undefined;
  const parent = raw['isFork'] === true && isRecord(raw['parent']) ? raw['parent'] : undefined;
  return {
    defaultBranch: text(raw['defaultBranchRef']['name']),
    parent:
      parent !== undefined && isRecord(parent['owner'])
        ? { owner: text(parent['owner']['login']), name: text(parent['name']) }
        : undefined,
  };
}

/** Check-run conclusions and commit-status states; anything unlisted is pending. */
const CHECK_STATES: Readonly<Record<string, CheckState>> = {
  SUCCESS: 'passed',
  NEUTRAL: 'skipped',
  SKIPPED: 'skipped',
  FAILURE: 'failed',
  ERROR: 'failed',
  CANCELLED: 'failed',
  TIMED_OUT: 'failed',
  ACTION_REQUIRED: 'failed',
  STARTUP_FAILURE: 'failed',
  STALE: 'failed',
};

export function decodeCheck(raw: unknown): PullRequestCheck {
  const entry = isRecord(raw) ? raw : {};
  // A check run reports `conclusion` once completed; a commit status reports `state`.
  const outcome = text(entry['conclusion']) || text(entry['state']);
  const url = httpsUrl(entry['detailsUrl']) ?? httpsUrl(entry['targetUrl']);
  return {
    name: text(entry['name']) || text(entry['context']) || 'check',
    state: Object.hasOwn(CHECK_STATES, outcome) ? (CHECK_STATES[outcome] as CheckState) : 'pending',
    ...(url === undefined ? {} : { url }),
  };
}

const PULL_REQUEST_STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' } as const;

/** Reruns can repeat a check; the dialog lists each name and link once. */
function decodeChecks(raw: unknown): PullRequestCheck[] {
  const checks = (Array.isArray(raw) ? raw : []).map(decodeCheck);
  return [...new Map(checks.map((check) => [`${check.name} ${check.url ?? ''}`, check])).values()];
}

/**
 * The pull request for this branch among `gh pr list` results: branch names
 * repeat across forks, so the head owner must match; an open one wins.
 */
export function selectPullRequest(raw: unknown, headOwner: string): PullRequestSummary | null {
  const own = (Array.isArray(raw) ? raw : []).filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      isRecord(entry['headRepositoryOwner']) &&
      text(entry['headRepositoryOwner']['login']).toLowerCase() === headOwner.toLowerCase(),
  );
  const entry = own.find((candidate) => candidate['state'] === 'OPEN') ?? own[0];
  if (entry === undefined) return null;
  return {
    number: typeof entry['number'] === 'number' ? entry['number'] : 0,
    url: httpsUrl(entry['url']) ?? '',
    title: text(entry['title']),
    state: PULL_REQUEST_STATES[text(entry['state']) as keyof typeof PULL_REQUEST_STATES] ?? 'closed',
    draft: entry['isDraft'] === true,
    base: text(entry['baseRefName']),
    checks: decodeChecks(entry['statusCheckRollup']),
  };
}
