/**
 * `coord_leases` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, parseLease } from './rows.ts';

export type CoordLeasesStore = Pick<
  CoordStore,
  'putLease' | 'getLeaseByTokenHash' | 'getLatestLeaseBySubject' | 'revokeLeasesBySubject'
>;

export function createLeasesStore(ctx: CoordStoreContext): CoordLeasesStore {
  const { db } = ctx;

  return {
    putLease(lease) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_leases
          (id, subject_id, kind, root_id, parent_id, depth, token_sha256, scopes_json, caps_json, issued_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        lease.id,
        lease.subjectId,
        lease.kind,
        lease.rootId,
        lease.parentId,
        lease.depth,
        lease.tokenSha256,
        JSON.stringify({ scopes: lease.scopes }),
        JSON.stringify(lease.caps),
        lease.issuedAt,
        lease.expiresAt,
        lease.revokedAt,
      );
    },

    getLeaseByTokenHash(tokenSha256) {
      const row = db.prepare('SELECT * FROM coord_leases WHERE token_sha256 = ?').get(tokenSha256);
      return row === undefined ? null : parseLease(asRow(row));
    },

    getLatestLeaseBySubject(subjectId) {
      const row = db
        .prepare(
          'SELECT * FROM coord_leases WHERE subject_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 1',
        )
        .get(subjectId);
      return row === undefined ? null : parseLease(asRow(row));
    },

    revokeLeasesBySubject(subjectId, revokedAt) {
      if (ctx.readonly) return;
      db.prepare('UPDATE coord_leases SET revoked_at = ? WHERE subject_id = ? AND revoked_at IS NULL').run(
        revokedAt,
        subjectId,
      );
    },
  };
}
