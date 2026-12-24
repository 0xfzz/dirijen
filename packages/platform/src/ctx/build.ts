/**
 * Pure wiring for `createCtx` (see `ctx.ts`): takes the host primitives as a
 * port so the binding composition, injected-env precedence and logger/spawn
 * delegation can be tested with fakes and without Node built-ins.
 */
import type { AdapterCtx, CtxOptions, SpawnOpts } from '@dirijen/protocol';

export interface CtxHostDeps {
  spawnChild(
    cmd: string,
    args: string[],
    opts: SpawnOpts,
    log: AdapterCtx['log'],
  ): AdapterCtx['spawn'] extends (...a: never[]) => infer R ? R : never;
  lines: AdapterCtx['lines'];
  createFs(): AdapterCtx['fs'];
  createProcessInfo(): AdapterCtx['process'];
  homedir(): string;
  tmpdir(): string;
  randomUUID(): string;
  hostEnv(): Record<string, string | undefined>;
  now(): number;
  cwd(): string;
  which: AdapterCtx['which'];
  sleep: AdapterCtx['sleep'];
}

export function buildCtx(
  opts: CtxOptions,
  deps: CtxHostDeps,
  createLog: (opts: CtxOptions) => AdapterCtx['log'],
): AdapterCtx {
  const log = createLog(opts);
  return {
    spawn: (cmd, args, spawnOpts) => deps.spawnChild(cmd, args, spawnOpts, log),
    lines: deps.lines,
    fs: deps.createFs(),
    process: deps.createProcessInfo(),
    homeDir: () => deps.homedir(),
    tmpDir: () => deps.tmpdir(),
    randomId: () => deps.randomUUID(),
    env: () => opts.env ?? deps.hostEnv(),
    clock: { now: () => deps.now() },
    log,
    which: deps.which,
    sleep: deps.sleep,
    cwd: () => deps.cwd(),
  };
}
