/**
 * Shared isomorphic contracts, constants, and settings normalization for the
 * global Kanban board plugin.
 */
import { isRecord } from '@dirijen/web-sdk';

export { isRecord };

export const PLUGIN_ID = 'kanban';
export const PAGE_PATH = '/kanban';
export const PANEL_ID = `${PLUGIN_ID}:panel`;
export const COMMAND_OPEN_ID = `${PLUGIN_ID}.open`;
export const BOARD_KV_KEY = 'board';
export const PROJECTS_KV_KEY = 'projects';
export const BOARD_KV_SCOPE = 'global' as const;
export const BOARD_SCHEMA_VERSION = 1;
export const PROJECTS_SCHEMA_VERSION = 2;

export const KANBAN_LIMITS = {
  maxProjects: 25,
  maxProjectIdLength: 48,
  maxProjectNameLength: 60,
  maxProjectKeyLength: 8,
  maxProjectDescriptionLength: 240,
  maxColumns: 20,
  maxTasks: 500,
  maxColumnIdLength: 48,
  maxColumnTitleLength: 60,
  maxTaskTitleLength: 200,
  maxTaskDescriptionLength: 8_000,
  maxLabelsPerTask: 10,
  maxLabelLength: 32,
  maxAssigneeLength: 64,
  maxActorLabelLength: 48,
  maxWipLimit: 999,
} as const;

export const KANBAN_COLUMN_TONES = ['neutral', 'info', 'warning', 'success', 'danger'] as const;
export type KanbanColumnTone = (typeof KANBAN_COLUMN_TONES)[number];

export const KANBAN_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type KanbanPriority = (typeof KANBAN_PRIORITIES)[number];

export interface KanbanActor {
  readonly kind: 'human' | 'agent';
  readonly sessionId?: string | undefined;
  readonly label?: string | undefined;
}

export interface KanbanColumn {
  readonly id: string;
  readonly title: string;
  readonly tone: KanbanColumnTone;
  readonly wipLimit?: number | undefined;
}

export interface KanbanTask {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly columnId: string;
  readonly order: number;
  readonly priority: KanbanPriority;
  readonly labels: readonly string[];
  readonly assignee?: string | undefined;
  readonly archived: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly updatedBy: KanbanActor;
}

export interface KanbanBoard {
  readonly version: number;
  readonly revision: number;
  readonly nextTaskNumber: number;
  readonly updatedAt: number;
  readonly columns: readonly KanbanColumn[];
  readonly tasks: readonly KanbanTask[];
}

export interface KanbanFilter {
  readonly columnId?: string | undefined;
  readonly priority?: KanbanPriority | undefined;
  readonly label?: string | undefined;
  readonly assignee?: string | undefined;
  readonly query?: string | undefined;
  readonly includeArchived?: boolean | undefined;
}

export interface KanbanColumnSummary extends KanbanColumn {
  readonly taskCount: number;
  readonly archivedCount: number;
  readonly overWip: boolean;
}

export interface KanbanBoardView {
  readonly version: number;
  readonly revision: number;
  readonly nextTaskNumber: number;
  readonly updatedAt: number;
  readonly columns: readonly KanbanColumnSummary[];
  readonly tasks: readonly KanbanTask[];
  readonly totalTasks: number;
  readonly archivedTasks: number;
}

export interface KanbanProject {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly description?: string | undefined;
  readonly board: KanbanBoard;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface KanbanProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly description?: string | undefined;
  readonly taskCount: number;
  readonly archivedCount: number;
  readonly columnCount: number;
  readonly revision: number;
  readonly isDefault: boolean;
  readonly updatedAt: number;
}

export interface KanbanWorkspaceState {
  readonly version: number;
  readonly activeProjectId: string;
  readonly projects: readonly KanbanProject[];
  readonly updatedAt: number;
}

export interface KanbanProjectBoardView extends KanbanBoardView {
  readonly project: KanbanProjectSummary;
  readonly projects: readonly KanbanProjectSummary[];
}

export interface KanbanSettings {
  readonly defaultColumnId?: string | undefined;
  readonly showArchivedByDefault?: boolean | undefined;
}

export const DEFAULT_KANBAN_COLUMNS: readonly KanbanColumn[] = [
  { id: 'backlog', title: 'Backlog', tone: 'neutral' },
  { id: 'todo', title: 'To Do', tone: 'info' },
  { id: 'in-progress', title: 'In Progress', tone: 'warning', wipLimit: 3 },
  { id: 'review', title: 'Review', tone: 'info' },
  { id: 'done', title: 'Done', tone: 'success' },
];

const DEFAULT_KANBAN_SETTINGS: Required<KanbanSettings> = {
  defaultColumnId: 'todo',
  showArchivedByDefault: false,
};

export const PRIORITY_LABELS: Readonly<Record<KanbanPriority, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

export const TONE_LABELS: Readonly<Record<KanbanColumnTone, string>> = {
  neutral: 'Neutral',
  info: 'Info',
  warning: 'Warning',
  success: 'Success',
  danger: 'Danger',
};

export const COLUMN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,7}$/;

export function deriveProjectKey(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  let key = '';
  if (words.length >= 2) {
    key = words
      .map((w) => w[0] ?? '')
      .join('')
      .slice(0, KANBAN_LIMITS.maxProjectKeyLength);
  } else if (words[0] !== undefined) {
    key = words[0].slice(0, 4);
  }
  key = key.replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]/.test(key)) key = `P${key}`;
  if (key.length < 2) key = `${key}B`;
  return key.slice(0, KANBAN_LIMITS.maxProjectKeyLength);
}

export function normalizeSettings(raw: unknown): Required<KanbanSettings> {
  if (!isRecord(raw)) return { ...DEFAULT_KANBAN_SETTINGS };
  const rawDefaultColumn = raw['defaultColumnId'];
  const defaultColumnId =
    typeof rawDefaultColumn === 'string' && COLUMN_ID_RE.test(rawDefaultColumn.trim())
      ? rawDefaultColumn.trim()
      : DEFAULT_KANBAN_SETTINGS.defaultColumnId;
  const rawShowArchived = raw['showArchivedByDefault'];
  const showArchivedByDefault =
    typeof rawShowArchived === 'boolean' ? rawShowArchived : DEFAULT_KANBAN_SETTINGS.showArchivedByDefault;
  return { defaultColumnId, showArchivedByDefault };
}

export function isKanbanPriority(value: unknown): value is KanbanPriority {
  return typeof value === 'string' && (KANBAN_PRIORITIES as readonly string[]).includes(value);
}

export function isKanbanColumnTone(value: unknown): value is KanbanColumnTone {
  return typeof value === 'string' && (KANBAN_COLUMN_TONES as readonly string[]).includes(value);
}

export function slugifyColumnId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, KANBAN_LIMITS.maxColumnIdLength);
  return cleaned;
}

export function apiBasePath(): string {
  return `/api/plugins/${PLUGIN_ID}`;
}
