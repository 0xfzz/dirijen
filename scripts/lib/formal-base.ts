/**
 * Resolves the git base commit for `formal:affected` in CI.
 *
 * On pushes, comparing against `github.event.before` skips models whenever the
 * previous push's formal run was canceled or failed. This helper walks recent
 * completed push runs for the branch and returns the newest commit whose formal
 * jobs all succeeded (or were skipped cleanly after a successful plan) and that
 * is an ancestor of HEAD. If none is found, it returns `undefined` so the
 * caller checks every model rather than silently dropping coverage.
 */

export interface WorkflowJobSummary {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export interface WorkflowRunSummary {
  readonly id: number;
  readonly head_sha: string;
  readonly status: string;
  readonly conclusion: string | null;
}

const isFormalJob = (name: string): boolean =>
  name === 'formal' || name === 'formal-plan' || name.startsWith('formal (');

/** True when a completed workflow run finished every formal job without cancel/failure. */
export function runFormalPassed(jobs: readonly WorkflowJobSummary[]): boolean {
  const formalJobs = jobs.filter((job) => isFormalJob(job.name));
  if (formalJobs.length === 0) return false;
  return formalJobs.every(
    (job) => job.status === 'completed' && (job.conclusion === 'success' || job.conclusion === 'skipped'),
  );
}

export interface ResolveFormalBaseDeps {
  readonly fetchJson: (url: string, headers: Readonly<Record<string, string>>) => Promise<unknown>;
  readonly isAncestor: (sha: string) => boolean;
}

export interface ResolveFormalBaseOptions {
  readonly eventName: string;
  readonly refName: string;
  readonly repository: string;
  readonly currentRunId: number | undefined;
  readonly token: string | undefined;
  readonly fallbackSince: string | undefined;
  readonly apiBase?: string;
}

export interface ResolvedFormalBase {
  /** Base SHA/ref to pass to `changesSince` / `formal:affected`, or `undefined` to check all models. */
  readonly base: string | undefined;
  readonly reason: string;
}

const defaultFetchJson: ResolveFormalBaseDeps['fetchJson'] = async (url, headers) => {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}`);
  }
  return response.json();
};

async function didRunFormalPass(
  run: WorkflowRunSummary,
  apiBase: string,
  repository: string,
  headers: Readonly<Record<string, string>>,
  fetchJson: ResolveFormalBaseDeps['fetchJson'],
): Promise<'ci' | 'formal' | undefined> {
  // Fast path: a fully green CI run already has passing formal jobs.
  if (run.conclusion === 'success') return 'ci';
  // Otherwise check whether formal itself succeeded even if another job (e.g. Windows) failed.
  const jobsUrl = `${apiBase}/repos/${repository}/actions/runs/${run.id}/jobs?per_page=50`;
  try {
    const jobsPayload = (await fetchJson(jobsUrl, headers)) as { readonly jobs?: WorkflowJobSummary[] };
    return runFormalPassed(jobsPayload.jobs ?? []) ? 'formal' : undefined;
  } catch {
    return undefined;
  }
}

const formatFoundReason = (kind: 'ci' | 'formal', sha: string, skippedCount: number): string => {
  const label = kind === 'ci' ? 'last passing CI run' : 'last passing formal run';
  const note = skippedCount > 0 ? ` (covering ${skippedCount} canceled/failed push(es))` : '';
  return `${label} ${sha.slice(0, 9)}${note}`;
};

/**
 * Pick the newest ancestor push run whose formal jobs all passed.
 * Pure over the injected `fetchJson` and `isAncestor` ports so unit tests cover every edge.
 */
export async function resolveFormalBase(
  options: ResolveFormalBaseOptions,
  deps: ResolveFormalBaseDeps,
): Promise<ResolvedFormalBase> {
  if (options.eventName !== 'push') {
    return {
      base: options.fallbackSince,
      reason: options.fallbackSince ? `event ${options.eventName} base` : 'no base ref provided',
    };
  }
  if (!options.token || !options.repository || !options.refName) {
    return {
      base: options.fallbackSince,
      reason: 'GitHub API env unavailable; falling back to event before SHA',
    };
  }
  const apiBase = (options.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${options.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const runsUrl =
    `${apiBase}/repos/${options.repository}/actions/workflows/ci.yml/runs` +
    `?branch=${encodeURIComponent(options.refName)}&event=push&status=completed&per_page=20`;

  let runs: readonly WorkflowRunSummary[];
  try {
    const payload = (await deps.fetchJson(runsUrl, headers)) as {
      readonly workflow_runs?: WorkflowRunSummary[];
    };
    runs = payload.workflow_runs ?? [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      base: undefined,
      reason: `could not query previous formal runs (${message}); checking all models`,
    };
  }

  let skippedCount = 0;
  for (const run of runs) {
    if (run.id === options.currentRunId || run.status !== 'completed' || !run.head_sha) continue;
    if (!deps.isAncestor(run.head_sha)) continue;
    const passed = await didRunFormalPass(run, apiBase, options.repository, headers, deps.fetchJson);
    if (passed !== undefined) {
      return { base: run.head_sha, reason: formatFoundReason(passed, run.head_sha, skippedCount) };
    }
    skippedCount += 1;
  }

  return {
    base: undefined,
    reason: 'no prior passing formal run in the last 20 pushes; checking all models',
  };
}

export { defaultFetchJson };
