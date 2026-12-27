/**
 * Interface C — the wire schema the server and the browser both agree on.
 *
 * **Types only.** This module is imported by both halves, so it must not carry
 * runtime weight the browser cannot pay for. It imports nothing but `type`s, so
 * it erases completely at build time.
 *
 * The types here are **derived from `Dirijen` itself** rather than re-declared.
 * That is the mechanical-map rule (§PLAN §6) made structural: a route's response
 * type is literally the return type of the one core method behind it, so the wire
 * cannot silently drift from interface B. If core changes a return type, this
 * file changes with it and the compiler says so.
 *
 * `Message`/`Session`/`StreamItem` and friends are imported from `@dirijen/protocol`
 * for the same reason — a second copy of a core shape is a second thing to keep
 * in step, and the whole point of `web` is that there is only one.
 *
 * This module is a facade over cohesion-focused slices under `./api/`: panes and
 * workspaces, sessions and messages, route responses, request bodies, and wire
 * errors/streams. It re-exports every symbol so public barrels and deep imports
 * keep working unchanged.
 */
export * from './api/errors-streams.ts';
export * from './api/pane-workspace.ts';
export * from './api/requests.ts';
export * from './api/responses.ts';
export * from './api/session.ts';

// --- re-exports the client and UI want by name --------------------------------

export type {
  Acceptance,
  AdapterInfo,
  Attachment,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  CompactionOutcome,
  CreateSession,
  EffortLevel,
  ForkOptions,
  LoginResult,
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
  MessageOpts,
  Model,
  PointerResolution,
  PolicyIntent,
  PromptOpts,
  QuotaWindow,
  RecallConfig,
  RecallPreview,
  RecallReference,
  RecallScope,
  RecallStats,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  Turn,
  Usage,
  ViewPointer,
} from '@dirijen/protocol';
export type { FileKind } from './file-kind.ts';
export type {
  GitPanelBlobOutcome,
  GitPanelCommit,
  GitPanelFileRow,
  GitPanelHistoryOutcome,
  GitPanelMode,
  GitPanelPatchesOutcome,
  GitPanelPatchFragment,
  GitPanelPatchOutcome,
  GitPanelScope,
  GitPanelSide,
  GitPanelStatusOutcome,
  GitPanelViewMode,
  SessionDirEntry,
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
} from './git-types.ts';
export type {
  PluginBootstrapEntry,
  PluginBootstrapResponse,
  PluginInstallBody,
  PluginInstallPreview,
  PluginInstallPreviewResponse,
  PluginInstallResponse,
  PluginListResponse,
  PluginReorderBody,
  PluginReorderResponse,
  PluginSettingsResponse,
  PluginSettingsUpdateBody,
  PluginSnapshot,
  PluginToggleResponse,
} from './plugins.ts';
