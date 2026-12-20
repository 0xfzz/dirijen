/**
 * Web-side `GitRunner` re-export: the hardened process runner lives in the
 * shared `@dirijen/platform` port so `@dirijen/web` and `@dirijen/coordination`
 * consume one implementation.
 */

export {
  createCliGitRunner,
  defaultGitRunner,
  GIT_DEFAULT_MAX_BYTES,
  GIT_DEFAULT_TIMEOUT_MS,
  type GitExecOptions,
  type GitExecResult,
  type GitRunner,
} from '@dirijen/platform';
