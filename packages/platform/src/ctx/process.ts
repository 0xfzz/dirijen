/**
 * Spawning a harness process and stopping its whole tree.
 *
 * Kept apart from `createCtx` because it is the one part with real subtlety
 * (process groups, EPIPE, escalation), and it deserves to be read alone.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import type { AdapterCtx, ByteStream, Child, ProcessSignal, SpawnOpts } from '@dirijen/protocol';
import { withSyncedPwd } from '@dirijen/protocol';
import { signalProcessTree } from '../process.ts';
import { trackSpawn } from '../process-ledger.ts';
import { DEFAULT_PROCESS_KILL_GRACE_MS } from '../timeouts.ts';

/** An empty byte stream — for an inherited/absent pipe. */
const EMPTY_STREAM: ByteStream = {
  async *[Symbol.asyncIterator]() {},
};

export interface ProcessExitSource {
  once(event: 'exit', listener: () => void): unknown;
  removeListener(event: 'exit', listener: () => void): unknown;
}

export function spawnChild(
  cmd: string,
  args: string[],
  opts: SpawnOpts,
  log: AdapterCtx['log'],
  hostProcess: ProcessExitSource = process,
  baseEnv: Record<string, string | undefined> = process.env,
): Child {
  // Its own process group (POSIX), so a harness's shells, MCP servers and
  // builds can be signalled together. Node's `signal:` option is NOT used:
  // it only SIGTERMs the direct child and would orphan the grandchildren.
  const group = process.platform !== 'win32';
  const mergedEnv = { ...baseEnv, ...(opts.env ?? {}) };
  const child = nodeSpawn(cmd, args, {
    cwd: opts.cwd,
    env: withSyncedPwd(mergedEnv, opts.cwd),
    stdio: opts.stdio === 'inherit' ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    detached: group,
  });
  // A child can die between our write and its delivery. Without this, Node
  // re-emits EPIPE as an uncaught 'error' event and takes the whole process
  // down — no try/catch around `write()` can catch an async stream error.
  child.stdin?.on('error', () => {
    /* the child is gone; writes become no-ops */
  });
  let done = false;
  let underlyingError: (Error & { readonly code?: string }) | undefined;
  const exited = new Promise<number>((resolve) => {
    child.on('error', (error: Error & { readonly code?: string }) => {
      done = true;
      underlyingError = error;
      resolve(-1);
    });
    child.on('close', (code, signal) => {
      done = true;
      resolve(signal ? -1 : (code ?? -1));
    });
  });

  // Outlives us on disk if we die without running any handler.
  if (child.pid !== undefined) void exited.then(trackSpawn(child.pid));

  const signalTree = (signal: ProcessSignal): void => {
    if (child.pid === undefined) return;
    signalProcessTree(child, signal, group);
  };

  let stopping: Promise<number> | null = null;
  const stop = (): Promise<number> => {
    if (stopping) return stopping;
    stopping = (async () => {
      signalTree('SIGTERM');
      const grace = opts.killGraceMs ?? DEFAULT_PROCESS_KILL_GRACE_MS;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([
        exited.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), grace);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
      // Even if the leader exited, grandchildren may linger in the group.
      signalTree('SIGKILL');
      if (timedOut) log.warn({ msg: 'child ignored SIGTERM; sent SIGKILL', cmd, pid: child.pid });
      return exited;
    })();
    return stopping;
  };

  if (opts.signal) {
    if (opts.signal.aborted) void stop();
    else opts.signal.addEventListener('abort', () => void stop(), { once: true });
  }
  // Never leave a tree behind if dirijen itself exits.
  const onExit = (): void => {
    if (!done) signalTree('SIGKILL');
  };
  hostProcess.once('exit', onExit);
  void exited.then(() => hostProcess.removeListener('exit', onExit));

  return {
    pid: child.pid,
    stdout: child.stdout ?? EMPTY_STREAM,
    stderr: child.stderr ?? EMPTY_STREAM,
    exited,
    get exitError() {
      return underlyingError;
    },
    stop,
    // Writing to a child that already exited raises EPIPE asynchronously and
    // would crash the caller. A dead process accepts nothing silently.
    write: (data: string) => {
      const stdin = child.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) return false;
      try {
        return stdin.write(data);
      } catch {
        return false;
      }
    },
    drain: () => {
      const stdin = child.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable || stdin.writableNeedDrain !== true) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          stdin.removeListener('drain', onDrain);
          stdin.removeListener('error', onError);
        };
        const onDrain = (): void => {
          cleanup();
          resolve();
        };
        const onError = (error: Error): void => {
          cleanup();
          reject(error);
        };
        stdin.once('drain', onDrain);
        stdin.once('error', onError);
        void exited.then(() => {
          cleanup();
          resolve();
        });
      });
    },
    end: () => {
      const stdin = child.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) return;
      try {
        stdin.end();
      } catch {
        /* already gone */
      }
    },
    kill: (signal: ProcessSignal = 'SIGTERM') => signalTree(signal),
  };
}
