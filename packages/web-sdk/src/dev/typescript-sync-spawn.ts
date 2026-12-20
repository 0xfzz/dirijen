/**
 * TypeScript 7's synchronous API talks to a compiler child process through raw
 * POSIX pipe file descriptors (`child.stdout._handle.fd`). Bun's
 * `node:child_process` streams do not expose those handles, so back the pipes
 * with FIFOs opened as raw descriptors for the duration of the spawn call.
 */
import * as nodeChildProcess from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSync, constants, mkdtempSync, openSync, rmSync } from '@dirijen/platform/fs';

interface RawPipePair {
  readonly toChildFd: number;
  readonly fromChildFd: number;
}

interface PipeStreamHandle {
  readonly fd: number;
  setBlocking?: (blocking: boolean) => void;
}

function openFifoPair(): RawPipePair {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-ts-api-'));
  const stdinPath = join(dir, 'stdin.fifo');
  const stdoutPath = join(dir, 'stdout.fifo');
  let toChildFd: number | undefined;
  let fromChildFd: number | undefined;
  try {
    const mkfifo = nodeChildProcess.spawnSync('mkfifo', [stdinPath, stdoutPath], { stdio: 'pipe' });
    if (mkfifo.status !== 0) {
      const reason = mkfifo.error?.message ?? mkfifo.stderr?.toString().trim() ?? 'mkfifo failed';
      throw new Error(`Could not create pipes for the TypeScript API process: ${reason}`);
    }
    toChildFd = openSync(stdinPath, constants.O_RDWR);
    fromChildFd = openSync(stdoutPath, constants.O_RDWR);
    return { toChildFd, fromChildFd };
  } catch (error) {
    if (toChildFd !== undefined) closeSync(toChildFd);
    if (fromChildFd !== undefined) closeSync(fromChildFd);
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createFakePipeStream(
  fd: number,
  setClosed: () => void,
  isClosed: () => boolean,
): {
  readonly _handle: PipeStreamHandle;
  pause(): void;
  unref(): void;
  destroy(): void;
} {
  return {
    _handle: { fd, setBlocking: () => {} },
    pause: () => {},
    unref: () => {},
    destroy: () => {
      if (isClosed()) return;
      setClosed();
      try {
        closeSync(fd);
      } catch {
        // The descriptor may already be gone if the process exited abruptly.
      }
    },
  };
}

function spawnWithRawPipeFds(
  file: string,
  args: readonly string[],
  options: { stdio?: readonly unknown[]; windowsHide?: boolean } = {},
): object {
  const { toChildFd, fromChildFd } = openFifoPair();
  const stderr = options.stdio?.[2] ?? 'inherit';
  const child = nodeChildProcess.spawn(file, [...args], {
    stdio: [toChildFd, fromChildFd, stderr as 'inherit' | 'pipe' | 'ignore'],
    windowsHide: options.windowsHide ?? false,
  });
  let stdoutClosed = false;
  let stdinClosed = false;
  return {
    stdout: createFakePipeStream(
      fromChildFd,
      () => {
        stdoutClosed = true;
      },
      () => stdoutClosed,
    ),
    stdin: createFakePipeStream(
      toChildFd,
      () => {
        stdinClosed = true;
      },
      () => stdinClosed,
    ),
    kill: () => {
      try {
        child.kill();
      } catch {
        // The child may already have exited.
      }
    },
    unref: () => {
      child.unref();
    },
    get exitCode(): number | null {
      return child.exitCode;
    },
  };
}

const shimmedChildProcess = {
  ...nodeChildProcess,
  spawn: spawnWithRawPipeFds,
};

/**
 * Run a synchronous TypeScript API constructor under Bun with POSIX-compatible
 * child stdio handles. The patch is installed only for the synchronous
 * constructor call, where the compiler process is spawned.
 */
export function withTypeScriptSpawnShim<T>(create: () => T): T {
  const isBun = (globalThis as { Bun?: unknown }).Bun !== undefined;
  if (!isBun || process.platform === 'win32') return create();

  const runtimeProcess: { getBuiltinModule: (id: string) => object | undefined } = process;
  const originalGetBuiltinModule = runtimeProcess.getBuiltinModule;
  runtimeProcess.getBuiltinModule = (id: string): object | undefined =>
    id === 'node:child_process' ? shimmedChildProcess : originalGetBuiltinModule.call(runtimeProcess, id);
  try {
    return create();
  } finally {
    runtimeProcess.getBuiltinModule = originalGetBuiltinModule;
  }
}
