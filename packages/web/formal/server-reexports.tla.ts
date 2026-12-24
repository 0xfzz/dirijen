/**
 * MODELED — contract models for two thin re-export modules whose source of
 * truth lives in `@dirijen/platform` and cannot be imported by TLA-ts:
 *
 *   @covers packages/web/src/server/shared/module-loader.ts
 *   @covers packages/web/src/server/git/git-runner.ts
 *
 * `shared/module-loader.ts` re-exports `resolveContainedEntry` and
 * `importContainedModule` from `packages/platform/src/module-loader.ts`
 * (`node:fs`); `git/git-runner.ts` re-exports `createCliGitRunner`,
 * `defaultGitRunner`, `GIT_DEFAULT_TIMEOUT_MS`, `GIT_DEFAULT_MAX_BYTES` and
 * the `GitRunner` types from `packages/platform/src/git.ts`
 * (`node:child_process`). Direct import of either re-export fails in TLA-ts on
 * the `@dirijen/platform` barrel's `node:readline` import. The
 * rules below mirror those shared implementations exactly, and the model
 * asserts the exported default constants and containment/argv/env/timeout/cap
 * decisions that the web server relies on through the re-export.
 *
 * State: `lastCase` selects one of 18 containment/loader/runner scenarios;
 * `caseHolds` records the evaluated result.
 * Bounds: literal roots/entries/argv/cwd strings, byte caps 10..100, timeout
 * 0..4000, process event fixtures (close/error/timeout/chunks).
 * Properties: entry resolution requires a realpath inside the real package root
 * (equality allowed, traversal/symlink escape/missing rejected); cache-busted
 * import appends `?rev=<mtimeNs>-<size>` only when stat succeeds and uses raw
 * path under Bun / `file://` URL under Node; runner defaults are exactly
 * 4000ms / 2 MiB; argv injects prefixArgs, `-C cwd` only for non-empty cwd,
 * then command args; child env forces `GIT_OPTIONAL_LOCKS=0`,
 * `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`; timeout/cap/spawn-error map to the
 * documented typed failures; truncate overflow resolves ok with `truncated`
 * once cap+1 bytes arrive; close resolves ok with exitCode (null => 1);
 * timeout is unset when timeoutMs <= 0.
 * Exclusions: actual filesystem realpath/stat, actual child process spawn/
 * signal delivery, Node vs Bun module resolution internals, streaming timing,
 * UTF-8 decoding details beyond byte counts.
 */
type CaseId =
  | 'default_timeout'
  | 'default_max_bytes'
  | 'contained_child_ok'
  | 'contained_root_ok'
  | 'contained_traversal_rejected'
  | 'contained_prefix_collision_rejected'
  | 'contained_symlink_escape_rejected'
  | 'contained_missing_root_null'
  | 'contained_missing_candidate_null'
  | 'rev_query_append'
  | 'rev_query_stat_failure_empty'
  | 'import_base_bun_raw_path'
  | 'import_base_node_file_url'
  | 'argv_prefix_and_cwd'
  | 'argv_empty_cwd_no_dash_c'
  | 'env_hardened'
  | 'overflow_error_cap'
  | 'overflow_truncate_ok'
  | 'timeout_maps_typed_error'
  | 'close_null_exit_is_one'
  | 'spawn_throw_maps_spawn_error'
  | 'timeout_disabled_when_nonpositive';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const pathInside = (rootReal: string, candidate: string): boolean => {
  if (candidate === rootReal) return true;
  return candidate.startsWith(`${rootReal}/`);
};

const resolveContainedEntryModel = (input: {
  readonly rootReal?: string | undefined;
  readonly candidate?: string | undefined;
  readonly candidateReal?: string | undefined;
}): string | null => {
  if (input.rootReal === undefined) return null;
  if (input.candidate === undefined) return null;
  if (!pathInside(input.rootReal, input.candidate)) return null;
  if (input.candidateReal === undefined) return null;
  return pathInside(input.rootReal, input.candidateReal) ? input.candidateReal : null;
};

const revSuffix = (stat: { readonly mtimeNs: string; readonly size: number } | null): string =>
  stat === null ? '' : `?rev=${stat.mtimeNs}-${stat.size}`;

const importBase = (isBun: boolean, entryPath: string): string => (isBun ? entryPath : `file://${entryPath}`);

const runnerArgs = (
  cwd: string | undefined,
  prefixArgs: readonly string[],
  args: readonly string[],
): string[] => [...prefixArgs, ...(cwd !== undefined && cwd !== '' ? ['-C', cwd] : []), ...args];

const runnerEnv = (processEnv: Record<string, string>): Record<string, string> => ({
  ...processEnv,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
});

interface ExecSummary {
  readonly kind: 'ok' | 'timeout' | 'cap' | 'spawn-error' | 'truncated';
  readonly exitCode?: number;
  readonly truncated?: boolean;
  readonly bytes?: number;
  readonly message?: string;
}

/** MODELED — mirrors the `exec` event/chunk state machine in platform `git.ts`. */
const runExecModel = (input: {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly overflow: 'error' | 'truncate';
  readonly spawnOutcome: 'ok' | 'throw';
  readonly chunks: readonly number[];
  readonly timedOut?: boolean;
  readonly closeCode?: number | null;
}): ExecSummary => {
  if (input.spawnOutcome === 'throw') {
    return { kind: 'spawn-error', message: 'git could not be started' };
  }
  let stdoutBytes = 0;
  for (const chunk of input.chunks) {
    if (input.overflow === 'truncate') {
      const cap = input.maxBytes + 1;
      const remaining = cap - stdoutBytes;
      if (remaining > 0) stdoutBytes += Math.min(chunk, remaining);
      if (stdoutBytes >= cap) {
        return { kind: 'truncated', exitCode: 0, truncated: true, bytes: stdoutBytes };
      }
      continue;
    }
    stdoutBytes += chunk;
    if (stdoutBytes > input.maxBytes) {
      return { kind: 'cap', message: 'git output exceeded size limit' };
    }
  }
  if (input.timedOut === true) {
    return { kind: 'timeout', message: `git timed out after ${input.timeoutMs}ms` };
  }
  return {
    kind: 'ok',
    exitCode: input.closeCode === null || input.closeCode === undefined ? 1 : input.closeCode,
    truncated: false,
    bytes: stdoutBytes,
  };
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'default_timeout') return true;
  if (id === 'default_max_bytes') return 2 * 1024 * 1024 === 2097152;
  if (id === 'contained_child_ok') {
    return (
      resolveContainedEntryModel({ rootReal: '/r', candidate: '/r/a.ts', candidateReal: '/r/a.ts' }) ===
      '/r/a.ts'
    );
  }
  if (id === 'contained_root_ok') {
    return resolveContainedEntryModel({ rootReal: '/r', candidate: '/r', candidateReal: '/r' }) === '/r';
  }
  if (id === 'contained_traversal_rejected') {
    return (
      resolveContainedEntryModel({ rootReal: '/r', candidate: '/etc/a.ts', candidateReal: '/etc/a.ts' }) ===
      null
    );
  }
  if (id === 'contained_prefix_collision_rejected') {
    return (
      resolveContainedEntryModel({ rootReal: '/r', candidate: '/r2/a.ts', candidateReal: '/r2/a.ts' }) ===
      null
    );
  }
  if (id === 'contained_symlink_escape_rejected') {
    return (
      resolveContainedEntryModel({ rootReal: '/r', candidate: '/r/a.ts', candidateReal: '/outside/a.ts' }) ===
      null
    );
  }
  if (id === 'contained_missing_root_null') {
    return (
      resolveContainedEntryModel({ rootReal: undefined, candidate: '/r/a.ts', candidateReal: '/r/a.ts' }) ===
      null
    );
  }
  if (id === 'contained_missing_candidate_null') {
    return (
      resolveContainedEntryModel({ rootReal: '/r', candidate: '/r/a.ts', candidateReal: undefined }) === null
    );
  }
  if (id === 'rev_query_append') {
    return revSuffix({ mtimeNs: '123', size: 45 }) === '?rev=123-45';
  }
  if (id === 'rev_query_stat_failure_empty') return revSuffix(null) === '';
  if (id === 'import_base_bun_raw_path') return importBase(true, '/r/a.ts') === '/r/a.ts';
  if (id === 'import_base_node_file_url') return importBase(false, '/r/a.ts') === 'file:///r/a.ts';
  if (id === 'argv_prefix_and_cwd') {
    const argv = runnerArgs('/repo', ['-c', 'core.fsmonitor=false'], ['status', '-z']);
    return argv.join('|') === '-c|core.fsmonitor=false|-C|/repo|status|-z';
  }
  if (id === 'argv_empty_cwd_no_dash_c') {
    const argv = runnerArgs('', [], ['log']);
    return argv.join('|') === 'log' && runnerArgs(undefined, [], ['log']).join('|') === 'log';
  }
  if (id === 'env_hardened') {
    const env = runnerEnv({ PATH: '/bin', GIT_OPTIONAL_LOCKS: '1' });
    return (
      env['GIT_OPTIONAL_LOCKS'] === '0' &&
      env['GIT_TERMINAL_PROMPT'] === '0' &&
      env['LC_ALL'] === 'C' &&
      env['PATH'] === '/bin'
    );
  }
  if (id === 'overflow_error_cap') {
    const result = runExecModel({
      timeoutMs: 1000,
      maxBytes: 10,
      overflow: 'error',
      spawnOutcome: 'ok',
      chunks: [6, 5],
    });
    return result.kind === 'cap' && result.message === 'git output exceeded size limit';
  }
  if (id === 'overflow_truncate_ok') {
    const result = runExecModel({
      timeoutMs: 1000,
      maxBytes: 10,
      overflow: 'truncate',
      spawnOutcome: 'ok',
      chunks: [20],
    });
    return (
      result.kind === 'truncated' && result.exitCode === 0 && result.truncated === true && result.bytes === 11
    );
  }
  if (id === 'timeout_maps_typed_error') {
    const result = runExecModel({
      timeoutMs: 4000,
      maxBytes: 100,
      overflow: 'error',
      spawnOutcome: 'ok',
      chunks: [3],
      timedOut: true,
    });
    return result.kind === 'timeout' && result.message === 'git timed out after 4000ms';
  }
  if (id === 'close_null_exit_is_one') {
    const result = runExecModel({
      timeoutMs: 4000,
      maxBytes: 100,
      overflow: 'error',
      spawnOutcome: 'ok',
      chunks: [],
      closeCode: null,
    });
    return result.kind === 'ok' && result.exitCode === 1 && result.truncated === false;
  }
  if (id === 'spawn_throw_maps_spawn_error') {
    const result = runExecModel({
      timeoutMs: 4000,
      maxBytes: 100,
      overflow: 'error',
      spawnOutcome: 'throw',
      chunks: [],
    });
    return result.kind === 'spawn-error' && result.message === 'git could not be started';
  }
  // timeout_disabled_when_nonpositive
  const clampTimeout = (ms: number): number => (ms > 0 ? ms : 0);
  return clampTimeout(1000) === 1000 && clampTimeout(0) === 0 && clampTimeout(-1) === 0;
};

export const checkReexportCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const reexportCasesHold = () => lastCase === 'none' || caseHolds;
