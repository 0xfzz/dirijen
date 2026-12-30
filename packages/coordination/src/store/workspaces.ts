/**
 * `coord_workspaces` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { parseWorkspaceRow } from './rows.ts';

export type CoordWorkspacesStore = Pick<
  CoordStore,
  'putWorkspace' | 'getWorkspaceByParticipant' | 'listOpenWorkspaces' | 'markWorkspaceIntegrated'
>;

export function createWorkspacesStore(ctx: CoordStoreContext): CoordWorkspacesStore {
  const { db } = ctx;

  return {
    putWorkspace(lease) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_workspaces
          (id, participant_id, root_cwd, worktree_path, branch, base_commit, seeded_skill_path, port,
           provisioned_json, created_at, integrated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        lease.port ?? null,
        lease.provisioned === undefined ? null : JSON.stringify(lease.provisioned),
        lease.createdAt,
        lease.integratedAt,
      );
    },

    getWorkspaceByParticipant(participantId) {
      const row = db
        .prepare('SELECT * FROM coord_workspaces WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(participantId);
      return row === undefined ? null : parseWorkspaceRow(row);
    },

    listOpenWorkspaces() {
      return db
        .prepare('SELECT * FROM coord_workspaces WHERE integrated_at IS NULL')
        .all()
        .map(parseWorkspaceRow);
    },

    markWorkspaceIntegrated(id, integratedAt) {
      if (ctx.readonly) return;
      db.prepare('UPDATE coord_workspaces SET integrated_at = ? WHERE id = ?').run(integratedAt, id);
    },
  };
}
