/**
 * `coord_workspaces` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, parseWorkspaceRow } from './rows.ts';

export type CoordWorkspacesStore = Pick<
  CoordStore,
  'putWorkspace' | 'getWorkspaceByParticipant' | 'markWorkspaceIntegrated'
>;

export function createWorkspacesStore(ctx: CoordStoreContext): CoordWorkspacesStore {
  const { db } = ctx;

  return {
    putWorkspace(lease) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_workspaces
          (id, participant_id, root_cwd, worktree_path, branch, base_commit, seeded_skill_path, created_at, integrated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          integrated_at = excluded.integrated_at`,
      ).run(
        lease.id,
        lease.participantId,
        lease.rootCwd,
        lease.worktreePath,
        lease.branch,
        lease.baseCommit,
        lease.seededSkillPath ?? null,
        lease.createdAt,
        lease.integratedAt,
      );
    },

    getWorkspaceByParticipant(participantId) {
      const row = db
        .prepare('SELECT * FROM coord_workspaces WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(participantId);
      return row === undefined ? null : parseWorkspaceRow(asRow(row));
    },

    markWorkspaceIntegrated(id, integratedAt) {
      if (ctx.readonly) return;
      db.prepare('UPDATE coord_workspaces SET integrated_at = ? WHERE id = ?').run(integratedAt, id);
    },
  };
}
