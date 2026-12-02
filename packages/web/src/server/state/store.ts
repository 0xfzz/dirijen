/**
 * Persistence adapter for web UI workspaces and per-session overlay metadata.
 *
 * `JsonFileStateStore` is the default disk implementation (atomic tmp+rename
 * writes serialized via a write queue). Tests or custom embeddings can supply
 * an in-memory or alternate `StateStore` adapter without touching callers.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface StateSnapshot<W, M> {
  readonly workspaces: readonly W[];
  readonly meta: Record<string, M>;
}

export interface StateStore<W, M> {
  load(): Promise<{ readonly workspaces: W[]; readonly meta: Record<string, M> }>;
  save(snapshot: StateSnapshot<W, M>): Promise<void>;
}

/**
 * Create a JSON-on-disk `StateStore` under `stateDir` (or a no-op in-memory
 * store when `stateDir` is omitted).
 */
export function createJsonFileStateStore<W, M>(stateDir?: string): StateStore<W, M> {
  const workspacesFile = stateDir ? join(stateDir, 'workspaces.json') : null;
  const metaFile = stateDir ? join(stateDir, 'ui-sessions.json') : null;
  let writeChain = Promise.resolve();

  return {
    async load() {
      if (!stateDir || !workspacesFile || !metaFile) {
        return { workspaces: [], meta: {} };
      }
      await mkdir(stateDir, { recursive: true, mode: 0o700 });

      let workspaces: W[] = [];
      try {
        workspaces = JSON.parse(await readFile(workspacesFile, 'utf8')) as W[];
      } catch {
        // First run or unreadable file starts empty.
      }

      let meta: Record<string, M> = {};
      try {
        meta = JSON.parse(await readFile(metaFile, 'utf8')) as Record<string, M>;
      } catch {
        // First run or unreadable file starts empty.
      }

      return { workspaces, meta };
    },

    async save(snapshot) {
      if (!workspacesFile || !metaFile) return;
      const wsPayload = JSON.stringify(snapshot.workspaces, null, 2);
      const metaPayload = JSON.stringify(snapshot.meta, null, 2);

      writeChain = writeChain.then(async () => {
        const wsTmp = `${workspacesFile}.tmp`;
        const metaTmp = `${metaFile}.tmp`;
        await writeFile(wsTmp, wsPayload, { mode: 0o600 });
        await rename(wsTmp, workspacesFile);
        await writeFile(metaTmp, metaPayload, { mode: 0o600 });
        await rename(metaTmp, metaFile);
      });
      await writeChain;
    },
  };
}
