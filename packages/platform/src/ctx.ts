/**
 * `createCtx` — the concrete OS binding of `AdapterCtx` (see `@dirijen/protocol`).
 *
 * All I/O goes through one explicitly-passed object: no imported singletons,
 * no DI container. Tests pass fakes and run the whole runtime with no
 * processes and no filesystem — which is what makes fixture replay possible.
 */
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import type { AdapterCtx, CtxOptions } from '@dirijen/protocol';
import { createLogger, lines, sleep, which } from './ctx/env.ts';
import { createFs } from './ctx/fs.ts';
import { spawnChild } from './ctx/process.ts';
import { createProcessInfo } from './ctx/process-info.ts';

export function createCtx(opts: CtxOptions = {}): AdapterCtx {
  const log = createLogger(opts);
  return {
    spawn: (cmd, args, spawnOpts) => spawnChild(cmd, args, spawnOpts, log),
    lines,
    fs: createFs(),
    process: createProcessInfo(),
    homeDir: () => homedir(),
    tmpDir: () => tmpdir(),
    randomId: () => randomUUID(),
    env: () => opts.env ?? process.env,
    clock: { now: () => Date.now() },
    log,
    which,
    sleep,
    cwd: () => process.cwd(),
  };
}
