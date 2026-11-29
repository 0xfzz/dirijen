/** Workspaces: one per cwd, created on demand. */

import type { Workspace } from '../../contract/api.ts';
import { WorkspaceNotFoundError } from '../errors.ts';
import type { Store } from '../store.ts';

export interface Workspaces {
  /** The workspace for `cwd`, created if it does not exist yet. */
  ensure(cwd: string, name?: string): Workspace;
  /** A known workspace, or `WorkspaceNotFoundError`. */
  require(id: string): Workspace;
}

export function createWorkspaces(store: Store, now: () => number): Workspaces {
  let counter = 0;

  return {
    ensure(cwd, name) {
      const existing = store.allWorkspaces().find((w) => w.cwd === cwd);
      if (existing) return existing;
      counter += 1;
      const workspace: Workspace = {
        id: `ws_${counter}`,
        name: name ?? cwd.split('/').filter(Boolean).pop() ?? cwd,
        cwd,
        createdAt: now(),
      };
      store.putWorkspace(workspace);
      return workspace;
    },

    require(id) {
      const workspace = store.getWorkspace(id);
      if (!workspace) throw new WorkspaceNotFoundError(id);
      return workspace;
    },
  };
}
