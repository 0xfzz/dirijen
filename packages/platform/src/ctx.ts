/**
 * `createCtx` — the concrete OS binding of `AdapterCtx` (see `@dirijen/protocol`).
 *
 * All I/O goes through one explicitly-passed object: no imported singletons,
 * no DI container. Tests pass fakes and run the whole runtime with no
 * processes and no filesystem — which is what makes fixture replay possible.
 */
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import type { AdapterCtx, CtxOptions, FetchLike } from '@dirijen/protocol';
import { buildCtx, type CtxHostDeps } from './ctx/build.ts';
import { createLogger, lines, sleep, which } from './ctx/env.ts';
import { createFs } from './ctx/fs.ts';
import { spawnChild } from './ctx/process.ts';
import { createProcessInfo } from './ctx/process-info.ts';

export const platformFetch: FetchLike = (url, init) => {
  const requestInit: RequestInit = {};
  if (init?.method !== undefined) requestInit.method = init.method;
  if (init?.headers !== undefined) {
    requestInit.headers = init.headers as NonNullable<RequestInit['headers']>;
  }
  if (init?.body !== undefined) {
    requestInit.body =
      typeof init.body === 'string' ? init.body : (init.body as NonNullable<RequestInit['body']>);
  }
  if (init?.signal !== undefined) requestInit.signal = init.signal;
  if (init?.redirect !== undefined) requestInit.redirect = init.redirect;
  return fetch(url, requestInit);
};

const hostDeps: CtxHostDeps = {
  spawnChild: (cmd, args, opts, log, baseEnv) => spawnChild(cmd, args, opts, log, process, baseEnv),
  lines,
  createFs: () => createFs(),
  createProcessInfo: () => createProcessInfo(),
  homedir,
  tmpdir,
  randomUUID,
  hostEnv: () => process.env,
  now: () => Date.now(),
  cwd: () => process.cwd(),
  which,
  sleep,
  fetch: platformFetch,
};

export function createCtx(opts: CtxOptions = {}): AdapterCtx {
  return buildCtx(opts, hostDeps, createLogger);
}
