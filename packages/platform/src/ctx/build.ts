/**
 * Pure wiring for `createCtx` (see `ctx.ts`): takes the host primitives as a
 * port so the binding composition, injected-env precedence, HTTP fetch, and
 * logger/spawn delegation can be tested with fakes and without Node built-ins.
 */
import type { AdapterCtx, CtxOptions, FetchLike, SpawnOpts } from '@dirijen/protocol';

export interface CtxHostDeps {
  spawnChild(
    cmd: string,
    args: string[],
    opts: SpawnOpts,
    log: AdapterCtx['log'],
    baseEnv?: Record<string, string | undefined>,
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
  which(cmd: string, env: Record<string, string | undefined>): Promise<string | null>;
  sleep: AdapterCtx['sleep'];
  fetch: FetchLike;
}

export function buildCtx(
  opts: CtxOptions,
  deps: CtxHostDeps,
  createLog: (opts: CtxOptions) => AdapterCtx['log'],
): AdapterCtx {
  const log = createLog(opts);
  const env = (): Record<string, string | undefined> => opts.env ?? deps.hostEnv();
  return {
    spawn: (cmd, args, spawnOpts) => deps.spawnChild(cmd, args, spawnOpts, log, env()),
    lines: deps.lines,
    fs: deps.createFs(),
    process: deps.createProcessInfo(),
    homeDir: () => deps.homedir(),
    tmpDir: () => deps.tmpdir(),
    randomId: () => deps.randomUUID(),
    env,
    clock: { now: () => deps.now() },
    log,
    which: (cmd) => deps.which(cmd, env()),
    sleep: deps.sleep,
    cwd: () => deps.cwd(),
    fetch: deps.fetch,
  };
}
