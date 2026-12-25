/**
 * Error copy/fix mapping shared by composer preflight and coordination surfaces.
 */
import { describeError } from '@dirijen/web-sdk/client';

export interface CoordinationErrorCopy {
  readonly title: string;
  readonly message: string;
  readonly fix?: 'open-catalog' | 'retry';
}

const ERROR_COPY: Readonly<Record<string, CoordinationErrorCopy>> = {
  TARGET_IN_OTHER_RUN: {
    title: 'Session belongs to another run',
    message: 'That session is already attached to a different coordination run.',
  },
  COST_TIER_EXCEEDED: {
    title: 'Cost tier not allowed',
    message: 'The requested profile exceeds the allowed cost ceiling for this run.',
    fix: 'open-catalog',
  },
  CAP_EXCEEDED: {
    title: 'Run cap reached',
    message: 'This run has reached its participant or turn cap.',
  },
  CATALOG_NO_MATCH: {
    title: 'Catalog profile missing',
    message: 'The coordinator could not find that catalog profile. Check Agent Catalog settings.',
    fix: 'open-catalog',
  },
  MODEL_NOT_FOUND: {
    title: 'Model unavailable',
    message: 'The bound model is missing or not authenticated.',
    fix: 'open-catalog',
  },
  WORKTREE_UNAVAILABLE: {
    title: 'Isolated workspace unavailable',
    message: 'A git repository is required for isolated worktrees.',
  },
  WORKTREE_CONFLICT: {
    title: 'Worktree merge conflict',
    message: 'Merging this worktree conflicted with local changes. Worktree preserved for resolution.',
  },
  VERSION_CONFLICT: {
    title: 'State version conflict',
    message: 'Another agent updated this blackboard key first. Reload the latest version and try again.',
    fix: 'retry',
  },
  UNAUTHORISED: {
    title: 'Action not permitted',
    message: 'This operation is not authorized for the current agent or run policy.',
  },
  LEASE_REVOKED: {
    title: 'Agent authorization expired',
    message: 'This agent lease was revoked after completion or cancellation.',
  },
  MAX_DEPTH_EXCEEDED: {
    title: 'Maximum delegation depth reached',
    message: 'Sub-agent spawning is capped at the run depth ceiling.',
  },
  MODEL_REQUIRED: {
    title: 'Model required',
    message: 'Select or configure a model for this catalog profile before spawning.',
    fix: 'open-catalog',
  },
  MODEL_NOT_CATALOGED: {
    title: 'Model not in Agent Catalog',
    message: 'Raw model overrides require a matching Agent Catalog entry or explicit permission.',
    fix: 'open-catalog',
  },
  PARTICIPANT_NOT_FOUND: {
    title: 'Agent not found',
    message: 'The target participant no longer exists in this run.',
  },
  MESSAGE_NOT_FOUND: {
    title: 'Message not found',
    message: 'The referenced coordination message could not be found.',
  },
  INVALID_STATE: {
    title: 'Action not available',
    message: 'The target or session is not in a state that can accept this action.',
    fix: 'retry',
  },
};

export function coordinationErrorCopy(error: unknown): CoordinationErrorCopy {
  const code =
    typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  if (code !== undefined && ERROR_COPY[code] !== undefined) {
    return ERROR_COPY[code] as CoordinationErrorCopy;
  }
  const message = describeError(error ?? 'Unknown error');
  return { title: 'Coordination error', message };
}
