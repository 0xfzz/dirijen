/**
 * Canonical client `ExtensionPoint`s shared between `@dirijen/web` built-ins and
 * external plugins. Built-ins self-host at `layer: 'builtin', priority: 0`.
 */

import type { ReactNode } from 'react';
import type { FileKind, Session, SessionFilesTextData, Workspace } from '../../contracts/api.ts';
import {
  createExtensionPoint,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  getExtensionPoint,
  listExtensionPoints,
  type RegisteredContribution,
} from '../../shared/extension-registry.ts';
import { actionContributionExtensionPoint } from './actions.ts';
import {
  commandExtensionPoint,
  commandInterceptorExtensionPoint,
  keybindingExtensionPoint,
} from './command-bus.ts';
import { composerInterceptorExtensionPoint } from './composer-intercept.ts';
import { inspectorPanelExtensionPoint } from './inspector-panels.ts';
import { paneTemplateExtensionPoint } from './pane-templates.ts';
import { sessionFilterExtensionPoint, sessionSortExtensionPoint } from './session-ext.ts';
import { themeExtensionPoint } from './theme-registry.ts';
import { threadEventFolderExtensionPoint } from './thread-events.ts';

export {
  createExtensionPoint,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  getExtensionPoint,
  listExtensionPoints,
  type RegisteredContribution,
};

/** Declarative specification for an overlay page rendered at `/<path>`. */
export interface OverlayPageSpec {
  readonly id: string;
  readonly path: string;
  readonly aliases?: readonly string[] | undefined;
  readonly title?: string | undefined;
  readonly legacyKind?: 'gallery' | 'plugins' | undefined;
  readonly render: (ctx: { readonly pageId: string; readonly onBack: () => void }) => ReactNode;
}

export const overlayPageExtensionPoint = createExtensionPoint<OverlayPageSpec>({
  id: 'ui.page',
  capability: ['ui:pages', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
});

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

export const sidebarViewExtensionPoint = createExtensionPoint<SidebarViewSpec>({
  id: 'sidebar.view',
  capability: ['ui:slots', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
});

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

export const filePreviewerExtensionPoint = createExtensionPoint<FilePreviewContributionSpec>({
  id: 'file.previewer',
  capability: ['ui:slots', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => b.priority - a.priority || a.order - b.order || a.seq - b.seq,
});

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

export const completionProviderExtensionPoint = createExtensionPoint<InputCompletionProviderSpec>({
  id: 'input.completionProvider',
  capability: ['composer:providers', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => b.priority - a.priority || a.order - b.order || a.id.localeCompare(b.id),
});

export const ExtensionPoints = {
  inspectorPanel: inspectorPanelExtensionPoint,
  paneTemplate: paneTemplateExtensionPoint,
  sessionFilter: sessionFilterExtensionPoint,
  sessionSort: sessionSortExtensionPoint,
  composerInterceptor: composerInterceptorExtensionPoint,
  threadEventFolder: threadEventFolderExtensionPoint,
  theme: themeExtensionPoint,
  overlayPage: overlayPageExtensionPoint,
  sidebarView: sidebarViewExtensionPoint,
  filePreviewer: filePreviewerExtensionPoint,
  completionProvider: completionProviderExtensionPoint,
  command: commandExtensionPoint,
  commandInterceptor: commandInterceptorExtensionPoint,
  keybinding: keybindingExtensionPoint,
  action: actionContributionExtensionPoint,
} as const;
