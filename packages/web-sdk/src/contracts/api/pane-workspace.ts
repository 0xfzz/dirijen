/**
 * Pane, workspace, and filesystem wire contracts for interface C.
 *
 * Types only. Re-exported from `../api.ts` so the public contract surface is
 * unchanged.
 */

export interface Subworkspace {
  /** Normalized folder path on disk for this root folder or linked git worktree. */
  cwd: string;
  /** Short display label (git branch for a linked worktree, or folder basename). */
  name: string;
  /** Whether this entry is a directly attached folder or a discovered linked git worktree. */
  kind: 'folder' | 'worktree';
  /** Repository primary worktree root when inside a git repository. */
  repoRoot?: string;
  /** Checked-out branch name when inside a git worktree on a branch. */
  branch?: string;
  /** True when HEAD is detached in git. */
  detached?: boolean;
  /** True when this path is git's main working tree for its repository. */
  isMainWorktree?: boolean;
}

export const MAX_WORKSPACE_PANE_SESSIONS = 4;

export const PANE_GRID_TEMPLATES = [
  'single',
  'cols-2',
  'rows-2',
  'cols-3',
  'top-2-bottom-1',
  'top-1-bottom-2',
  'left-2-right-1',
  'left-1-right-2',
  'grid-2x2',
] as const;

export type PaneGridTemplate = (typeof PANE_GRID_TEMPLATES)[number];

/**
 * Built-in or plugin-registered grid template identifier. Using `(string & {})`
 * keeps literal autocomplete for built-in templates while remaining open to
 * plugin extension.
 */
export type PaneTemplateId = PaneGridTemplate | (string & {});

/** Leaf cell inside a declarative pane layout tree, bound to a zero-based slot index. */
export interface PaneLayoutLeafNode {
  readonly type: 'slot';
  readonly id: string;
  readonly slotIndex: number;
  readonly defaultSize?: number | undefined;
  readonly minSize?: number | undefined;
}

/** Nested horizontal/vertical split container inside a declarative pane layout tree. */
export interface PaneLayoutSplitNode {
  readonly type: 'split';
  readonly id: string;
  readonly orientation: 'horizontal' | 'vertical';
  readonly defaultSize?: number | undefined;
  readonly minSize?: number | undefined;
  readonly children: readonly PaneLayoutNode[];
}

export type PaneLayoutNode = PaneLayoutLeafNode | PaneLayoutSplitNode;

export interface PaneTemplatePreviewCell {
  readonly colSpan?: number | undefined;
  readonly rowSpan?: number | undefined;
}

export interface PaneTemplatePreviewSpec {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly PaneTemplatePreviewCell[];
}

/** Declarative specification for a swappable or plugin-contributed pane grid template. */
export interface PaneTemplateSpec {
  readonly id: PaneTemplateId;
  readonly label: string;
  readonly shortLabel: string;
  readonly slotCount: number;
  readonly selectableInSetup?: boolean | undefined;
  readonly layout: PaneLayoutNode;
  readonly preview: PaneTemplatePreviewSpec;
}

export interface WorkspacePaneSettings {
  template?: PaneTemplateId;
  /** Positional slot assignments (nullable for empty drop/select grid cells). */
  slots?: Array<string | null>;
  /** Saved split percentage sizes keyed by group/slot identifier. */
  sizes?: Record<string, number>;
  /** Session ID currently expanded fullscreen inside this pane, if any. */
  maximizedSessionId?: string;
}

export interface WorkspacePane {
  id: string;
  name: string;
  sessionIds: string[];
  createdAt: number;
  settings?: WorkspacePaneSettings;
}

declare const workspaceIdBrand: unique symbol;
declare const paneIdBrand: unique symbol;

export type WorkspaceId = string & { readonly [workspaceIdBrand]: 'WorkspaceId' };
export type PaneId = string & { readonly [paneIdBrand]: 'PaneId' };

export function asWorkspaceId(value: string): WorkspaceId {
  return value as WorkspaceId;
}
export function asPaneId(value: string): PaneId {
  return value as PaneId;
}
export function isWorkspaceId(value: unknown): value is WorkspaceId {
  return typeof value === 'string' && value.length > 0;
}
export function isPaneId(value: unknown): value is PaneId {
  return typeof value === 'string' && value.length > 0;
}

export type Pane = WorkspacePane;
export type PanesListResponse = Pane[];
export type PaneResponse = Pane;

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
  panes?: WorkspacePane[];
}

export interface FsDirEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
  isWorktree: boolean;
}

export interface FsDirsResponse {
  path: string;
  parent: string | null;
  home: string;
  entries: FsDirEntry[];
}

export interface FsFileEntry {
  name: string;
  relPath: string;
  mentionPath: string;
  fullPath: string;
  /** Omitted entries are files for backwards compatibility; directories set `'directory'`. */
  kind?: 'file' | 'directory';
  rootLabel?: string;
}

export interface FsFilesResponse {
  root: string;
  query: string;
  files: FsFileEntry[];
  truncated: boolean;
}
