/**
 * Canonical client `ExtensionPoint`s shared between `@dirijen/web` built-ins and
 * external plugins. Built-ins self-host at `layer: 'builtin', priority: 0`.
 */

import type { ReactNode } from 'react';
import type {
  CoordinationRecipeDto,
  FileKind,
  RecipeEditorContext,
  RecipeRunViewContext,
  Session,
  SessionFilesTextData,
  Workspace,
} from '../../contracts/index.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';

export type {
  RecipeEditorContext,
  RecipeEditorFieldValue,
  RecipeRunViewContext,
} from '../../contracts/coordination.ts';

import {
  type ExtensionPoint,
  type ExtensionPointRegistry,
  pluginLayerRank,
} from '../../shared/extension-registry.ts';
import type { CoordMessageDto } from '../api/coordination.ts';
import { type ActionContributionSpec, createActionExtensionPoint } from './actions-core.ts';
import { createChangeExtractorExtensionPoint, type PluginChangeExtractor } from './change-extractors-core.ts';
import {
  type CommandDefinition,
  type CommandInterceptorSpec,
  createCommandExtensionPoint,
  createCommandInterceptorExtensionPoint,
  createKeybindingExtensionPoint,
  type KeybindingRegistration,
} from './command-bus-core.ts';
import {
  type ComposerInterceptorRegistration,
  createComposerInterceptorExtensionPoint,
} from './composer-intercept-core.ts';
import { type CodeFenceRendererSpec, createCodeFenceExtensionPoint } from './fence/code-fence-core.ts';
import {
  createInspectorPanelExtensionPoint,
  type InspectorPanelRegistration,
} from './inspector-panels-core.ts';
import { createPaneTemplateExtensionPoint, type PaneTemplateRegistration } from './pane-templates-core.ts';
import {
  createSessionFilterExtensionPoint,
  createSessionSortExtensionPoint,
  type SessionFilterRegistration,
  type SessionSortRegistration,
} from './session-ext-core.ts';
import { createThemeExtensionPoint, type DirijenTheme } from './theme-registry-core.ts';
import {
  createThreadEventFolderExtensionPoint,
  type ThreadEventFolderRegistration,
} from './thread-events-core.ts';
import { createToolRendererExtensionPoint, type ToolRendererSpec } from './tool-renderers-core.ts';

/** Declarative specification for an overlay page rendered at `/<path>`. */
export interface OverlayPageSpec {
  readonly id: string;
  readonly path: string;
  readonly aliases?: readonly string[] | undefined;
  readonly title?: string | undefined;
  readonly legacyKind?: 'gallery' | 'plugins' | undefined;
  readonly render: (ctx: { readonly pageId: string; readonly onBack: () => void }) => ReactNode;
}

export function createOverlayPageExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<OverlayPageSpec> {
  return registry.create<OverlayPageSpec>({
    id: 'ui.page',
    capability: ['ui:pages', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  });
}

export interface SidebarViewCounts {
  readonly workspaces: number;
  readonly panes: number;
  readonly sessions: number;
}

export interface SidebarViewRenderContext {
  readonly filter: string;
  readonly loading: boolean;
  readonly error: string | null;
}

/** Declarative specification for a sidebar navigation tab & panel body. */
export interface SidebarViewSpec {
  readonly id: string;
  readonly dataUi?: string | undefined;
  readonly label: (counts: SidebarViewCounts) => string;
  readonly render: (ctx: SidebarViewRenderContext) => ReactNode;
}

export function createSidebarViewExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<SidebarViewSpec> {
  return registry.create<SidebarViewSpec>({
    id: 'sidebar.view',
    capability: ['ui:slots', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  });
}

export interface ExtensionFileRef {
  path: string;
  name: string;
  fileKind: FileKind;
  size?: number | undefined;
  mtimeMs?: number | undefined;
}

export interface FilePreviewContributionContext {
  readonly sessionId?: string | undefined;
  readonly file: ExtensionFileRef;
  readonly inlineUrl: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly textData: SessionFilesTextData | null;
}

/** Pluggable file preview adapter resolved by priority desc then order asc. */
export interface FilePreviewContributionSpec {
  readonly id: string;
  readonly wantsText: boolean;
  readonly supports: (file: ExtensionFileRef) => boolean;
  readonly render: (ctx: FilePreviewContributionContext) => ReactNode;
}

export function createFilePreviewerExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<FilePreviewContributionSpec> {
  return registry.create<FilePreviewContributionSpec>({
    id: 'file.previewer',
    capability: ['ui:slots', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.order - b.order || a.seq - b.seq,
  });
}

export interface PromptReferenceRenderContext {
  readonly reference: PromptReference;
  readonly layout: 'inline' | 'bar';
  readonly resolveUrl?: ((url: string) => string) | undefined;
}

export interface PromptReferencePreviewContext {
  readonly reference: PromptReference;
  readonly resolveUrl?: ((url: string) => string) | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly onUpdate?: ((next: PromptReference) => void) | undefined;
}

/**
 * Declarative presentation contract for a prompt-reference kind. Built-ins
 * register file/selection/diff/session/agent renderers at `layer: 'builtin'`;
 * plugins contribute their own kinds (e.g. annotation) through
 * `sdk.extensions.contribute('composer.promptReference', ...)`.
 */
export interface PromptReferencePresentationSpec {
  readonly kind: string;
  readonly label: string;
  readonly order?: number | undefined;
  readonly tone?: 'neutral' | 'agent' | 'warning' | 'info' | undefined;
  /** Whether tray chips can be dragged/reordered into the prompt. */
  readonly draggable?: boolean | undefined;
  /** Whether "Place in prompt" is offered for tray-only chips. */
  readonly placeable?: boolean | undefined;
  /** Whether the chip uses sans typography instead of monospace. */
  readonly sans?: boolean | undefined;
  /** Optional display path resolver; defaults to workspace-relative path + range. */
  readonly displayText?: ((reference: PromptReference, cwd?: string) => string) | undefined;
  /** Optional chip-label resolver; defaults to `reference.name`. */
  readonly chipLabel?: ((reference: PromptReference) => string) | undefined;
  /** Optional inline-only badge (for example `Attach` / `Spawn`). */
  readonly inlineBadge?: string | undefined;
  /** Fallback explanatory copy used by the built-in preview body. */
  readonly previewHint?: string | undefined;
  readonly renderIcon?: ((ctx: PromptReferenceRenderContext) => ReactNode) | undefined;
  readonly renderChipContent?: ((ctx: PromptReferenceRenderContext) => ReactNode) | undefined;
  readonly renderPreview?: ((ctx: PromptReferencePreviewContext) => ReactNode) | undefined;
}

export function createPromptReferenceExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<PromptReferencePresentationSpec> {
  return registry.create<PromptReferencePresentationSpec>({
    id: 'composer.promptReference',
    capability: ['ui:contribute', 'ui:slots'],
    dedupeById: true,
    sort: (a, b) => (a.spec.order ?? 100) - (b.spec.order ?? 100) || a.id.localeCompare(b.id),
  });
}

/** The chat being dragged, or picked, onto a composer. */
export interface SessionDropSource {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly title: string;
  readonly cwd?: string | undefined;
  /** It is the chat that owns the composer. */
  readonly current: boolean;
  readonly archived: boolean;
}

/**
 * One thing dropping a chat on the composer can do. Built-ins register Delegate
 * and Recall at `layer: 'builtin'`; a plugin adds its own zone with
 * `sdk.extensions.contribute('composer.sessionDropAction', ...)`.
 */
export interface SessionDropActionSpec {
  readonly id: string;
  readonly order?: number | undefined;
  readonly label: (source: SessionDropSource) => string;
  readonly hint: string;
  /** Why this action cannot take the chat, or `null` when it can. */
  readonly refusal?: ((source: SessionDropSource) => string | null) | undefined;
  /** The reference inserted into the prompt. */
  readonly toReference: (source: SessionDropSource) => PromptReference | null;
}

export function createSessionDropActionExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<SessionDropActionSpec> {
  return registry.create<SessionDropActionSpec>({
    id: 'composer.sessionDropAction',
    capability: ['ui:contribute', 'ui:slots'],
    dedupeById: true,
    sort: (a, b) => (a.spec.order ?? 100) - (b.spec.order ?? 100) || a.id.localeCompare(b.id),
  });
}

export interface InputCompletionMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface InputCompletionApplyResult {
  readonly text: string;
  readonly caret: number;
}

export interface InputCompletionProvider<TItem = unknown> {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly shortcutHint: string;
  readonly maxHeightClass?: string | undefined;
  readonly debounceMs?: number | undefined;
  readonly keyOf: (item: TItem) => string;
  readonly match: (text: string, cursor: number) => InputCompletionMatch | null;
  readonly loadItems: (
    match: InputCompletionMatch,
    signal?: AbortSignal,
  ) => Promise<readonly TItem[]> | readonly TItem[];
  readonly emptyMessage: (loading: boolean) => string;
  readonly shouldAcceptTabOrEnter?: ((item: TItem, text: string) => boolean) | undefined;
  readonly apply: (item: TItem, match: InputCompletionMatch, text: string) => InputCompletionApplyResult;
  readonly renderItem: (item: TItem) => ReactNode;
}

export interface InputCompletionProviderContext {
  readonly session?: Session | undefined;
  readonly workspace?: Workspace | undefined;
}

export interface InputCompletionProviderSpec {
  readonly id: string;
  readonly createProvider: (ctx: InputCompletionProviderContext) => InputCompletionProvider<unknown>;
}

export function createCompletionProviderExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<InputCompletionProviderSpec> {
  return registry.create<InputCompletionProviderSpec>({
    id: 'input.completionProvider',
    capability: ['composer:providers', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.order - b.order || a.id.localeCompare(b.id),
  });
}

export interface SettingsSectionContext {
  readonly sessionId?: string | undefined;
}

/** Declarative specification for a category panel inside the unified `⌘,` Settings modal. */
export interface SettingsSectionSpec {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  /** Nav glyph. Built-ins supply their own; plugin sections fall back to a puzzle piece. */
  readonly icon?: ReactNode | undefined;
  readonly render: (ctx: SettingsSectionContext) => ReactNode;
}

/**
 * Built-in categories first, then plugin layers, each in declared order.
 * `dedupeById` still lets a higher layer replace a built-in by reusing its id.
 */
const layerRank = pluginLayerRank;

export function createSettingsSectionExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<SettingsSectionSpec> {
  return registry.create<SettingsSectionSpec>({
    id: 'settings.section',
    capability: ['ui:pages', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => layerRank(a.layer) - layerRank(b.layer) || a.order - b.order || a.id.localeCompare(b.id),
  });
}

export type CoordinationEventCategory =
  | 'lifecycle'
  | 'messages'
  | 'attention'
  | 'workspace'
  | 'state'
  | 'recipes'
  | (string & {});

export interface CoordinationEventFormatterContext {
  readonly type: string;
  readonly data: Readonly<Record<string, unknown>>;
  /** Optional message lookup so formatters can resolve message-linked context. */
  readonly messageById?: ReadonlyMap<string, CoordMessageDto> | undefined;
}

export interface CoordinationEventFormatterSpec {
  readonly id: string;
  readonly category: CoordinationEventCategory;
  readonly match: (type: string) => boolean;
  readonly title: (ctx: CoordinationEventFormatterContext) => string;
  readonly summary?: ((ctx: CoordinationEventFormatterContext) => string | undefined) | undefined;
  readonly order?: number | undefined;
}

export function createCoordinationEventFormatterExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<CoordinationEventFormatterSpec> {
  return registry.create<CoordinationEventFormatterSpec>({
    id: 'coordination.journal.formatter',
    capability: ['ui:contribute'],
    dedupeById: true,
    sort: (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
  });
}

/** Declarative custom recipe editor rendered inside Settings → Recipes. */
export interface RecipeEditorSpec {
  readonly id: string;
  readonly priority: number;
  readonly supports: (recipe: CoordinationRecipeDto | null) => boolean;
  readonly render: (props: RecipeEditorContext) => ReactNode;
}

export function createRecipeEditorExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<RecipeEditorSpec> {
  return registry.create<RecipeEditorSpec>({
    id: 'coordination.recipeEditor',
    capability: ['ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  });
}

/** Declarative live run visualizer shown by the Crew / Agents panel. */
export interface RecipeRunViewSpec {
  readonly id: string;
  readonly priority: number;
  readonly supports: (ctx: RecipeRunViewContext) => boolean;
  readonly render: (props: RecipeRunViewContext) => ReactNode;
}

export function createRecipeRunViewExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<RecipeRunViewSpec> {
  return registry.create<RecipeRunViewSpec>({
    id: 'coordination.recipeRunView',
    capability: ['ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  });
}

export interface ClientExtensionPoints {
  readonly inspectorPanel: ExtensionPoint<InspectorPanelRegistration>;
  readonly paneTemplate: ExtensionPoint<PaneTemplateRegistration>;
  readonly sessionFilter: ExtensionPoint<SessionFilterRegistration>;
  readonly sessionSort: ExtensionPoint<SessionSortRegistration>;
  readonly composerInterceptor: ExtensionPoint<ComposerInterceptorRegistration>;
  readonly threadEventFolder: ExtensionPoint<ThreadEventFolderRegistration>;
  readonly theme: ExtensionPoint<DirijenTheme>;
  readonly overlayPage: ExtensionPoint<OverlayPageSpec>;
  readonly settingsSection: ExtensionPoint<SettingsSectionSpec>;
  readonly sidebarView: ExtensionPoint<SidebarViewSpec>;
  readonly filePreviewer: ExtensionPoint<FilePreviewContributionSpec>;
  readonly completionProvider: ExtensionPoint<InputCompletionProviderSpec>;
  readonly promptReference: ExtensionPoint<PromptReferencePresentationSpec>;
  readonly sessionDropAction: ExtensionPoint<SessionDropActionSpec>;
  readonly command: ExtensionPoint<CommandDefinition>;
  readonly commandInterceptor: ExtensionPoint<CommandInterceptorSpec>;
  readonly keybinding: ExtensionPoint<KeybindingRegistration>;
  readonly action: ExtensionPoint<ActionContributionSpec>;
  readonly changeExtractor: ExtensionPoint<PluginChangeExtractor<unknown, unknown>>;
  readonly toolRenderer: ExtensionPoint<ToolRendererSpec>;
  readonly coordinationEventFormatter: ExtensionPoint<CoordinationEventFormatterSpec>;
  readonly recipeEditor: ExtensionPoint<RecipeEditorSpec>;
  readonly recipeRunView: ExtensionPoint<RecipeRunViewSpec>;
  readonly codeFence: ExtensionPoint<CodeFenceRendererSpec>;
}

/** Create every client extension point owned by one runtime catalog. */
export function createClientExtensionPoints(registry: ExtensionPointRegistry): ClientExtensionPoints {
  return {
    inspectorPanel: createInspectorPanelExtensionPoint(registry),
    paneTemplate: createPaneTemplateExtensionPoint(registry),
    sessionFilter: createSessionFilterExtensionPoint(registry),
    sessionSort: createSessionSortExtensionPoint(registry),
    composerInterceptor: createComposerInterceptorExtensionPoint(registry),
    threadEventFolder: createThreadEventFolderExtensionPoint(registry),
    theme: createThemeExtensionPoint(registry),
    overlayPage: createOverlayPageExtensionPoint(registry),
    settingsSection: createSettingsSectionExtensionPoint(registry),
    sidebarView: createSidebarViewExtensionPoint(registry),
    filePreviewer: createFilePreviewerExtensionPoint(registry),
    completionProvider: createCompletionProviderExtensionPoint(registry),
    promptReference: createPromptReferenceExtensionPoint(registry),
    sessionDropAction: createSessionDropActionExtensionPoint(registry),
    command: createCommandExtensionPoint(registry),
    commandInterceptor: createCommandInterceptorExtensionPoint(registry),
    keybinding: createKeybindingExtensionPoint(registry),
    action: createActionExtensionPoint(registry),
    changeExtractor: createChangeExtractorExtensionPoint(registry),
    toolRenderer: createToolRendererExtensionPoint(registry),
    coordinationEventFormatter: createCoordinationEventFormatterExtensionPoint(registry),
    recipeEditor: createRecipeEditorExtensionPoint(registry),
    recipeRunView: createRecipeRunViewExtensionPoint(registry),
    codeFence: createCodeFenceExtensionPoint(registry),
  };
}
