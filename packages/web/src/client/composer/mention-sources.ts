/**
 * Declarative mention source registry for the composer `@` palette.
 *
 * The `@` trigger is strictly workspace files and folders. Agent spawn,
 * session delegation, and session recall use dedicated `+` menu dialogs;
 * their reference builders stay exported here for those dialogs and for
 * legacy draft/serialization compatibility.
 */

import {
  buildAgentProfileTargetReference,
  buildAgentSessionTargetReference,
  buildPromptReference,
  type FsFileEntry,
  type PromptReference,
  type Session,
} from '@dirijen/web-sdk';
import type {
  CatalogProfileDto,
  CoordinationApi,
  PluginsApi,
  SessionApi,
  SystemApi,
  WireClient,
} from '@dirijen/web-sdk/client';
import {
  buildSessionPromptReference,
  type SessionSearchFetcher,
  type SessionSearchHit,
  sessionToSessionSearchHit,
} from './completion-logic.ts';
import { directoryMentionToken, fileMentionToken, type MentionMatch } from './mention/grammar.ts';

export type { MentionMatch, MentionPrefix } from './mention/grammar.ts';
export { findMentionPaletteMatch } from './mention/grammar.ts';

export type MentionGroupId = 'agents' | 'sessions' | 'files' | 'recall-sessions' | 'plugins';

export interface AgentProfileMentionItem {
  readonly kind: 'agent-profile';
  readonly profile: CatalogProfileDto;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
}

export interface SessionAttachMentionItem {
  readonly kind: 'agent-session';
  readonly session: Session;
  readonly title: string;
  readonly attached: boolean;
  readonly otherRun: boolean;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
}

export interface FileMentionItem {
  readonly kind: 'file';
  readonly file: FsFileEntry;
}

export interface RecallSessionMentionItem {
  readonly kind: 'recall-session';
  readonly hit: SessionSearchHit;
}

export interface PluginMentionItem {
  readonly kind: 'plugin';
  readonly providerId: string;
  readonly item: unknown;
}

export type MentionItem =
  | AgentProfileMentionItem
  | SessionAttachMentionItem
  | FileMentionItem
  | RecallSessionMentionItem
  | PluginMentionItem;

export interface MentionSourcesClient {
  readonly sessions?: SessionApi['sessions'] | undefined;
  readonly fsFiles?: SystemApi['fsFiles'] | undefined;
  readonly coordinationCatalog?: CoordinationApi['coordinationCatalog'] | undefined;
  readonly coordinationParticipants?: CoordinationApi['coordinationParticipants'] | undefined;
  readonly coordinationRecipes?: CoordinationApi['coordinationRecipes'] | undefined;
  readonly agentToolsPlugins?: PluginsApi['agentToolsPlugins'] | undefined;
  readonly call?: WireClient['call'] | undefined;
}

export interface MentionSourceContext {
  readonly client: MentionSourcesClient;
  readonly session?: Session | undefined;
  readonly search: SessionSearchFetcher;
}

export interface MentionSourceSpec<TSource extends string = string, TItem extends MentionItem = MentionItem> {
  readonly id: TSource;
  readonly group: string;
  readonly hint: string;
  readonly order: number;
  readonly footerHint?: string;
  readonly match: (match: MentionMatch) => boolean;
  readonly load: (
    match: MentionMatch,
    ctx: MentionSourceContext,
    signal?: AbortSignal,
  ) => Promise<readonly TItem[]>;
  readonly itemToReference: (item: TItem, match: MentionMatch) => PromptReference | null;
}

function looksPathLike(term: string): boolean {
  return /[./\\]/.test(term);
}

function sessionDisplayTitle(session: Session): string {
  return session.title?.trim() || session.id;
}

export function buildAgentProfileReference(profile: CatalogProfileDto): PromptReference | null {
  return buildAgentProfileTargetReference({
    kind: 'agent-profile',
    label: profile.id,
    name: profile.id,
    profileId: profile.id,
    adapterId: profile.adapterId,
    model: profile.model,
    costTier: profile.costTier,
    agentOptions: {
      role: profile.title || profile.id,
      name: profile.id,
      workspaceMode: 'shared',
      ...(profile.effort !== undefined ? { effort: profile.effort } : {}),
      ...(profile.permissionMode !== undefined ? { permissionMode: profile.permissionMode } : {}),
    },
  });
}

function sanitizeAgentName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'agent';
}

/**
 * A delegate chip: sending it hands the task to that chat. It offers this chat's
 * context by default; `cwd` lets the composer warn about a different folder.
 */
export function buildSessionAttachReference(
  session: Pick<Session, 'id' | 'adapterId' | 'title'> & { readonly cwd?: string | undefined },
): PromptReference | null {
  const title = session.title?.trim() || session.id;
  const reference = buildAgentSessionTargetReference({
    kind: 'agent-session',
    label: title,
    name: title,
    sessionId: session.id,
    adapterId: session.adapterId,
    agentOptions: { role: 'peer', name: sanitizeAgentName(title) },
  });
  if (reference === null) return null;
  return { ...reference, data: { includeContext: true, ...(session.cwd ? { cwd: session.cwd } : {}) } };
}

function buildRecallReferenceFromSession(session: Session): PromptReference | null {
  return buildSessionPromptReference(sessionToSessionSearchHit(session, sessionDisplayTitle(session)));
}

const FILES_SOURCE: MentionSourceSpec<MentionGroupId, MentionItem> = {
  id: 'files',
  group: 'Workspace',
  hint: 'files and folders',
  order: 30,
  match: (match) => match.prefix === 'plain',
  async load(match, ctx) {
    if (ctx.client.fsFiles === undefined || ctx.session?.cwd === undefined) return [];
    const res = await ctx.client.fsFiles({
      cwd: ctx.session.cwd,
      ...(ctx.session.workspaceId !== undefined ? { workspaceId: ctx.session.workspaceId } : {}),
      ...(match.term !== '' ? { q: match.term } : {}),
      limit: match.term.includes('/') || looksPathLike(match.term) ? 20 : 16,
      includeDirs: true,
    });
    return (res.files ?? []).map((file) => ({ kind: 'file' as const, file }));
  },
  itemToReference(item) {
    if (item.kind !== 'file') return null;
    const isDirectory = item.file.kind === 'directory';
    const trimSlash = (value: string): string => value.replace(/[\\/]+$/, '');
    const label = isDirectory ? `${trimSlash(item.file.fullPath)}/` : item.file.fullPath;
    const name = isDirectory ? `${trimSlash(item.file.name)}/` : item.file.name;
    return buildPromptReference({
      kind: isDirectory ? 'directory' : 'file',
      label,
      name,
      token: isDirectory
        ? directoryMentionToken(item.file.mentionPath)
        : fileMentionToken(item.file.mentionPath),
    });
  },
};

export const BUILTIN_MENTION_SOURCES: readonly MentionSourceSpec[] = [FILES_SOURCE];

export {
  buildPluginPickerReference,
  buildRecipePickerReference,
  withInlineMentionReferences,
} from './mentions/mention-references.ts';

/** Build a recall reference for a Session row (used by the recall picker / legacy rows). */
export function recallReferenceForSessionItem(item: SessionAttachMentionItem): PromptReference | null {
  return buildRecallReferenceFromSession(item.session);
}
