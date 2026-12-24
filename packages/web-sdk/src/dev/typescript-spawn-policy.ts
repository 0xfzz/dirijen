/**
 * Pure spawn-shim policy for the TypeScript synchronous API workaround.
 *
 * The runtime patch and FIFO plumbing live in `typescript-sync-spawn.ts`; the
 * platform gate, patch/restore discipline, and fake pipe-handle lifecycle are
 * pure and injected with their runtime callbacks.
 */

export interface BuiltinModuleHolder {
  getBuiltinModule: (id: string) => object | undefined;
}

export interface PipeStreamHandle {
  readonly fd: number;
  setBlocking?: (blocking: boolean) => void;
}

export interface FakePipeStream {
  readonly _handle: PipeStreamHandle;
  pause(): void;
  unref(): void;
  destroy(): void;
}

export function shouldInstallTypeScriptSpawnShim(hasBun: boolean, platform: string): boolean {
  return hasBun && platform !== 'win32';
}

/**
 * Temporarily route `node:child_process` through `replacement` for the duration
 * of `create()`, restoring the original resolver even when `create` throws.
 */
export function withPatchedBuiltinModule<T>(
  holder: BuiltinModuleHolder,
  replacement: object,
  requestedId: string,
  create: () => T,
): T {
  const original = holder.getBuiltinModule;
  holder.getBuiltinModule = (id: string): object | undefined =>
    id === requestedId ? replacement : original.call(holder, id);
  try {
    return create();
  } finally {
    holder.getBuiltinModule = original;
  }
}

export function createFakePipeStream(
  fd: number,
  setClosed: () => void,
  isClosed: () => boolean,
  close: (fd: number) => void,
): FakePipeStream {
  return {
    _handle: { fd, setBlocking: () => {} },
    pause: () => {},
    unref: () => {},
    destroy: () => {
      if (isClosed()) return;
      setClosed();
      try {
        close(fd);
      } catch {
        // The descriptor may already be gone if the process exited abruptly.
      }
    },
  };
}
