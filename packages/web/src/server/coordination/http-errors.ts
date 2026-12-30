/**
 * `CoordError` → HTTP status mapping for coordination routes.
 *
 * Re-exported from `routes/coordination.ts` so existing route imports keep a
 * single compatibility surface.
 */

import { CoordError, type CoordErrorCode } from '@dirijen/coordination';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HttpError } from '../http.ts';

const COORD_ERROR_HTTP_STATUS: Readonly<Record<CoordErrorCode, ContentfulStatusCode>> = {
  PARTICIPANT_NOT_FOUND: 404,
  MESSAGE_NOT_FOUND: 404,
  MODEL_NOT_FOUND: 404,
  CATALOG_NO_MATCH: 404,
  UNAUTHORISED: 403,
  LEASE_REVOKED: 403,
  COST_TIER_EXCEEDED: 403,
  MODEL_NOT_CATALOGED: 403,
  CAP_EXCEEDED: 403,
  BUDGET_EXCEEDED: 403,
  MAX_DEPTH_EXCEEDED: 403,
  WORKTREE_CONFLICT: 409,
  COMMIT_REJECTED: 409,
  TARGET_IN_OTHER_RUN: 409,
  ACTIVE_RECIPE_RUN: 409,
  VERSION_CONFLICT: 409,
  WORKTREE_UNAVAILABLE: 503,
  INVALID_STATE: 400,
  MODEL_REQUIRED: 400,
};

export function toHttpError(error: unknown): never {
  if (error instanceof CoordError) {
    throw new HttpError(COORD_ERROR_HTTP_STATUS[error.code] ?? 400, error.code, error.message);
  }
  throw error;
}

/** Run one coordination route body, mapping `CoordError` to its HTTP status. */
export async function runCoordRoute<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    return toHttpError(error);
  }
}
