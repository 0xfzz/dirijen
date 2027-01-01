/**
 * `@dirijen/platform` — concrete OS and SQLite bindings for `@dirijen/protocol`.
 *
 * The `AdapterCtx` interface lives in `@dirijen/protocol`; this package provides
 * its concrete Bun implementation (process spawning, filesystem, env, clock,
 * logging) along with the portable `SqlDriver` contract and SQLite drivers.
 * No session state, no protocol engine: a fake context in tests replaces it.
 */

export type { FetchInit, FetchLike, FetchResponse } from '@dirijen/protocol';
export { withSyncedPwd } from '@dirijen/protocol';
export {
  type ApprovalPins,
  CODE_TRUST_FILE,
  createApprovalPins,
  type PinVerdict,
} from './approval-pins.ts';
export * from './async-context.ts';
export { compressText, decompressText } from './compression.ts';
export {
  APP_VERSION,
  CONTRACT_VERSION,
  type ContractVersion,
  DEFAULT_DEV_FIXTURE_PORT,
  DEFAULT_WEB_PORT,
  EnvError,
  type EnvRecord,
  envValue,
  type HomeDirResolver,
  homeDirFromEnv,
  LEGACY_STATE_DIR_NAME,
  PLATFORM_ENV_KEYS,
  STATE_DIR_ENV_KEY,
  STATE_DIR_NAME,
  WORKSPACE_DIR_NAME,
} from './config.ts';
export {
  type ContainedCopy,
  type CopyOutcome,
  type CopyRefusal,
  copyContainedFile,
  DEFAULT_CONTAINED_FILE_MAX_BYTES,
  isSafeRelativePath,
  readContainedFile,
  resolveFrom,
} from './contained-files.ts';
export { createFs } from './ctx/fs.ts';
export { createCtx, platformFetch } from './ctx.ts';
export { type EmbeddedLoader, embeddedPackages, embedModules } from './embedded.ts';
export {
  type BoolEnvOptions,
  createEnvReader,
  type EnvReader,
  type IntEnvOptions,
  legacyStateDirFor,
  legacyStateDirs,
  parseBoolEnv,
  parseIntEnv,
  type ResolveStateDirOptions,
  resolveHomeDir,
  resolveStateDir,
  resolveStateDirs,
  type SplitListOptions,
  type StateDirCandidates,
  splitListEnv,
  splitListValues,
} from './env.ts';
export * from './fs.ts';
export {
  createCliGitRunner,
  defaultGitRunner,
  type GitExecOptions,
  type GitExecResult,
  type GitRunner,
} from './git.ts';
export {
  createGlobMatcher,
  type GlobMatcher,
  globToRegExp,
} from './glob.ts';
export { moduleRelativePath, sha256Hex } from './hash.ts';
export {
  type JsonDecoder,
  type JsonTextSource,
  parseJsonText,
  readJsonFile,
  readJsonFileSync,
  readJsonFrom,
  type WriteJsonAtomicOptions,
  writeJsonAtomic,
} from './json-file.ts';
export {
  type LoopbackHttpHandler,
  type LoopbackHttpRequest,
  type LoopbackHttpResponse,
  type LoopbackHttpServerHandle,
  type LoopbackHttpServerOptions,
  startLoopbackHttpServer,
} from './loopback-http.ts';
export {
  constantTimeBearerMatch,
  joinStatePath,
  type LoopbackRpcHandle,
  type LoopbackRpcRequest,
  newRpcId,
  parentDirPath,
  randomHexToken,
  resolveAbsPath,
  type StartLoopbackRpcOptions,
  startLoopbackRpcServer,
} from './loopback-rpc.ts';
export {
  createCanvasImageTranscoder,
  createMediaStore,
  createStateMediaStore,
  DEFAULT_MEDIA_MAX_EDGE,
  DEFAULT_MEDIA_MAX_INPUT_BYTES,
  DEFAULT_MEDIA_MAX_NAME_LENGTH,
  DEFAULT_MEDIA_MAX_OUTPUT_BYTES,
  DEFAULT_MEDIA_MAX_TOTAL_BYTES,
  DEFAULT_MEDIA_TRANSCODE_ATTEMPTS,
  DEFAULT_MEDIA_TRANSCODE_MIN_QUALITY,
  DEFAULT_MEDIA_TRANSCODE_QUALITY,
  DEFAULT_MEDIA_TRANSCODE_QUALITY_STEP,
  DEFAULT_MEDIA_TRANSCODE_SCALE_STEP,
  decodeMediaPayload,
  type ImageTranscodeInput,
  type ImageTranscodeOutput,
  type ImageTranscoderOptions,
  type ImageTranscoderPort,
  isSafeMediaType,
  type MediaStoreOptions,
  type MediaStorePort,
  type MediaStorePutInput,
  normalizeMediaType,
  SAFE_MEDIA_TYPES,
  type StoredMediaFile,
  type StoredMediaInfo,
  sniffRasterMediaType,
} from './media.ts';
export { releaseMemory } from './memory.ts';
export {
  importContainedModule,
  resolveContainedEntry,
} from './module-loader.ts';
export { closeOwnedResources, type OwnedCloseOptions, type OwnedCloseStep } from './owned-close.ts';
export {
  isProcessAlive,
  type KillableChild,
  type ProcessAliveOptions,
  type ProcessStartIdOptions,
  processStartId,
  signalProcessTree,
} from './process.ts';
export {
  attachProcessLedger,
  createProcessLedger,
  killTrackedSpawns,
  type ProcessLedger,
  type ProcessLedgerDeps,
  shutdownSignals,
} from './process-ledger.ts';
export { randomHex, randomId, randomToken } from './random.ts';
export { runShellCommand, type ShellCommandOptions, type ShellCommandResult } from './shell-command.ts';
export { sleep } from './sleep.ts';
export type {
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
} from './sql.ts';
export { ensureColumn, tableColumns } from './sql-migrate.ts';
export {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  openSqlDatabase,
} from './sqlite-driver.ts';
export {
  applyStateDatabasePragmas,
  applyStateSchema,
  checkpointStateDatabase,
  DEFAULT_STATE_DATABASE_PRAGMAS,
  openStateDatabase,
  type SqlSchemaStep,
  STATE_DATABASE_DIR_MODE,
  STATE_DATABASE_FILE_MODE,
  STATE_DATABASE_SIDECAR_SUFFIXES,
  type StateDatabase,
  type StateDatabaseFs,
  type StateDatabaseOptions,
  type StateDatabasePragmas,
  secureStateDatabasePermissions,
  secureStateDatabasePermissionsSync,
} from './state-database.ts';
export { consumeObjectStream, mapObjectStream, type StreamPipelineStage } from './stream-pipeline.ts';
export {
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  DEFAULT_GIT_MAX_BYTES,
  DEFAULT_GIT_STDERR_MAX_BYTES,
  DEFAULT_GIT_TIMEOUT_MS,
  DEFAULT_PROCESS_KILL_GRACE_MS,
  DEFAULT_RECIPE_TIMEOUTS,
  DEFAULT_WEB_ATTENTION_TIMEOUT_MS,
  DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS,
  DEFAULT_WEB_AUTH_LOCKOUT_MS,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP,
  DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS,
  DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS,
  DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS,
  DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS,
  DEFAULT_WEB_TURN_TIMEOUT_MS,
  type DurationEnvOptions,
  type DurationUnit,
  GIT_DEFAULT_MAX_BYTES,
  GIT_DEFAULT_TIMEOUT_MS,
  parseDurationMs,
  parseTimeoutMsEnv,
  resolveTimeoutMs,
  TIMEOUT_POLICY,
  type TimeoutEnvOptions,
  timeoutFromEnv,
} from './timeouts.ts';
export {
  createDirectory,
  createWorkspaceFsService,
  DEFAULT_WORKSPACE_FS_LIMITS,
  DEFAULT_WORKSPACE_SKIP_DIRS,
  listDirectoryFolders,
  listWorkspaceFiles,
  type WorkspaceFsDirEntry,
  type WorkspaceFsDirsResponse,
  WorkspaceFsError,
  type WorkspaceFsErrorKind,
  type WorkspaceFsFileEntry,
  type WorkspaceFsFilesResponse,
  type WorkspaceFsLimits,
  type WorkspaceFsOptions,
  type WorkspaceFsService,
  type WorkspaceFsServiceOptions,
} from './workspace-fs.ts';
