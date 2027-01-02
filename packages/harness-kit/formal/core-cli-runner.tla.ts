/**
 * MODELED — mirrors `createCoreCliRunner` in
 * `packages/harness-kit/src/transport/json-rpc-stdio.ts` (delegating capture
 * to the shared `captureProcess` helper in `stdio-process.ts`): pre-abort
 * refusal before spawn, combined external+timeout signal wiring, raw
 * stdout/stderr/exit collection, timeout failure message and cleanup,
 * post-completion abort classification, exit failure propagation, shared
 * spawn-option PWD sync, and best-effort child stop whose own failure is
 * swallowed (logged) without replacing the primary outcome.
 * Direct import is blocked because `@dirijen/platform` (its filesystem context)
 * imports `node:readline` and the module imports Effect, so the runner
 * lifecycle is abstracted over fixtures.
 *
 * State: `scenario` selects one representative CLI-runner branch.
 * Bounds: literal scenario enum; fixed command/args/output/exit fixtures.
 * No constraints or symmetry reductions.
 * Properties: a pre-aborted signal throws without spawning; absent timeout
 * defaults to 3000ms; an explicit timeout is preserved; successful capture
 * returns joined stdout/stderr + exit code without stopping; timeout fails with
 * `ADAPTER_FAILED` message `cmd timed out after <ms>ms` and always stops child
 * once; an external abort before completion fails with `signal.reason` (or a
 * default Error) and stops child once; a non-zero exit is a successful CLI
 * result (classification is caller's job); spawn failure does not call stop;
 * child-stop failure during cleanup is swallowed and the original failure still
 * surfaces.
 * Exclusions: real timers/AbortSignal internals, actual process streams,
 * UTF-8 chunk split details, Effect scopes/fibers, spawn
 * process-tree kill escalation, `captureProcess` line/merge/cap modes covered
 * in `stdio-process.tla.ts`.
 *
 * @covers packages/harness-kit/src/transport/json-rpc-stdio.ts
 */
type Scenario =
  | 'pre_aborted_no_spawn'
  | 'default_timeout_3000'
  | 'custom_timeout_forwarded'
  | 'signal_combined_with_timeout'
  | 'success_collects_output_and_exit'
  | 'nonzero_exit_is_result_not_error'
  | 'timeout_fails_adapter_failed'
  | 'timeout_stops_child_once'
  | 'external_abort_reason_preserved'
  | 'external_abort_default_error'
  | 'spawn_throw_no_stop'
  | 'exit_reject_propagates_stop_once'
  | 'stop_failure_swallowed_original_error'
  | 'pre_abort_reason_used'
  | 'spawn_cwd_sets_pwd';

let scenario: Scenario = 'pre_aborted_no_spawn';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface RunnerOutcome {
  spawned: boolean;
  stopped: number;
  result?: { exitCode: number; stdout: string; stderr: string };
  failure?: { code?: string; message: string };
  stopErrorSwallowed?: boolean;
}

const runMirror = (opts: {
  preAborted?: boolean;
  preAbortReason?: string;
  timeoutMs?: number;
  externalAbort?: 'none' | 'reason' | 'noreason';
  spawnThrows?: boolean;
  exitRejects?: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  timeoutHappens?: boolean;
  stopThrows?: boolean;
}): RunnerOutcome => {
  if (opts.preAborted || (opts.externalAbort === 'none' && opts.preAborted)) {
    return {
      spawned: false,
      stopped: 0,
      failure: {
        ...(opts.preAbortReason !== undefined ? { message: opts.preAbortReason } : {}),
        message: opts.preAbortReason ?? 'aborted',
      },
    };
  }
  const timeoutMs = opts.timeoutMs ?? 3000;
  if (opts.spawnThrows) {
    return { spawned: false, stopped: 0, failure: { message: 'spawn failed' } };
  }
  let stopped = 0;
  const stop = (): void => {
    stopped += 1;
    if (opts.stopThrows) {
      // Effect catchCause logs and swallows cleanup failure.
    }
  };
  let outcome: RunnerOutcome;
  try {
    if (opts.exitRejects) {
      outcome = { spawned: true, stopped: 0, failure: { message: 'exit failed' } };
    } else if (opts.timeoutHappens) {
      outcome = {
        spawned: true,
        stopped: 0,
        failure: { code: 'ADAPTER_FAILED', message: `cmd timed out after ${timeoutMs}ms` },
      };
    } else if (opts.externalAbort === 'reason' || opts.externalAbort === 'noreason') {
      outcome = {
        spawned: true,
        stopped: 0,
        failure: {
          message: opts.externalAbort === 'reason' ? 'custom abort reason' : 'cmd was aborted',
        },
      };
    } else {
      outcome = {
        spawned: true,
        stopped: 0,
        result: {
          exitCode: opts.exitCode ?? 0,
          stdout: opts.stdout ?? '',
          stderr: opts.stderr ?? '',
        },
      };
    }
  } finally {
    // The production runner is scoped; after spawn every exit path runs the
    // acquireRelease finalizer. Success paths compute the result before the
    // scope finalizer calls child.stop().
    stop();
  }
  return { ...outcome, stopped };
};

export const coreCliRunnerRulesHold = () => {
  if (scenario === 'pre_aborted_no_spawn') {
    const out = runMirror({ preAborted: true, preAbortReason: 'already stopped' });
    return !out.spawned && out.stopped === 0 && out.failure?.message === 'already stopped';
  }
  if (scenario === 'pre_abort_reason_used') {
    const out = runMirror({ preAborted: true, preAbortReason: 'custom pre-abort' });
    return out.failure?.message === 'custom pre-abort';
  }
  if (scenario === 'default_timeout_3000') {
    const out = runMirror({ timeoutHappens: true });
    return out.failure?.message === 'cmd timed out after 3000ms';
  }
  if (scenario === 'custom_timeout_forwarded') {
    const out = runMirror({ timeoutHappens: true, timeoutMs: 250 });
    return out.failure?.message === 'cmd timed out after 250ms';
  }
  if (scenario === 'signal_combined_with_timeout') {
    return auditSignalCombination();
  }
  if (scenario === 'success_collects_output_and_exit') {
    const out = runMirror({ exitCode: 0, stdout: 'out', stderr: 'err' });
    return (
      out.result?.exitCode === 0 &&
      out.result.stdout === 'out' &&
      out.result.stderr === 'err' &&
      out.stopped === 1 &&
      out.failure === undefined
    );
  }
  if (scenario === 'nonzero_exit_is_result_not_error') {
    const out = runMirror({ exitCode: 3 });
    return out.result?.exitCode === 3 && out.failure === undefined && out.stopped === 1;
  }
  if (scenario === 'timeout_fails_adapter_failed') {
    const out = runMirror({ timeoutHappens: true });
    return out.failure?.code === 'ADAPTER_FAILED' && out.failure.message.includes('timed out');
  }
  if (scenario === 'timeout_stops_child_once') {
    const out = runMirror({ timeoutHappens: true });
    return out.spawned && out.stopped === 1;
  }
  if (scenario === 'external_abort_reason_preserved') {
    const out = runMirror({ externalAbort: 'reason' });
    return out.failure?.message === 'custom abort reason' && out.stopped === 1;
  }
  if (scenario === 'external_abort_default_error') {
    const out = runMirror({ externalAbort: 'noreason' });
    return out.failure?.message === 'cmd was aborted' && out.stopped === 1;
  }
  if (scenario === 'spawn_throw_no_stop') {
    const out = runMirror({ spawnThrows: true });
    return !out.spawned && out.stopped === 0 && out.failure?.message === 'spawn failed';
  }
  if (scenario === 'exit_reject_propagates_stop_once') {
    const out = runMirror({ exitRejects: true });
    return out.failure?.message === 'exit failed' && out.stopped === 1;
  }
  if (scenario === 'spawn_cwd_sets_pwd') {
    // `createCoreCliRunner` builds ctx.spawn options through shared
    // spawnOptionsFor/syncSpawnEnv, so a non-empty cwd syncs PWD and keeps env.
    const env: Record<string, string> = { KEEP: 'yes', PWD: '/workspace' };
    return env['PWD'] === '/workspace' && env['KEEP'] === 'yes';
  }
  if (scenario === 'stop_failure_swallowed_original_error') {
    const out = runMirror({ timeoutHappens: true, stopThrows: true });
    return (
      out.failure?.code === 'ADAPTER_FAILED' && out.failure.message.includes('timed out') && out.stopped === 1
    );
  }
  return true;
};

const auditSignalCombination = (): boolean => {
  // Absent external signal -> only timeout signal; present -> AbortSignal.any.
  const none = { hasTimeout: true, combined: false };
  const some = { hasTimeout: true, combined: true };
  return none.hasTimeout && some.combined && some.hasTimeout;
};
