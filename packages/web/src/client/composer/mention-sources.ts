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

export type MentionPrefix = 'plain' | 'spawn' | 'agent' | 'session';

export interface MentionMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
  readonly prefix: MentionPrefix;
  readonly term: string;
}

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
  readonly call?: WireClient['call'] | undefined;
}

export interface MentionSourceContext {
  readonly client: MentionSourcesClient;
  readonly session?: Session | undefined;
  readonly activeSession?: Session | undefined;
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

function mentionTokenAt(value: string, cursor: number): { start: number; end: number; query: string } | null {
  if (cursor < 1 || cursor > value.length) return null;
  let tokenStart = cursor;
  while (tokenStart > 0 && !/\s/.test(value[tokenStart - 1] as string)) tokenStart -= 1;
  const token = value.slice(tokenStart, cursor);
  const atOffset = token.lastIndexOf('@');
  if (atOffset < 0) return null;
  const atIndex = tokenStart + atOffset;
  const prevChar = atIndex > 0 ? (value[atIndex - 1] as string) : '';
  if (prevChar !== '' && !/[\s([{'"`,]/.test(prevChar)) return null;
  return { start: atIndex, end: cursor, query: value.slice(atIndex + 1, cursor) };
}

/** Parse the `@` query at the cursor. Only workspace files/folders are built in. */
export function findMentionPaletteMatch(text: string, cursor: number): MentionMatch | null {
  const raw = mentionTokenAt(text, cursor);
  if (raw === null) return null;
  return { ...raw, prefix: 'plain', term: raw.query };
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

export function buildSessionAttachReference(
  session: Session | Pick<Session, 'id' | 'adapterId' | 'title'>,
): PromptReference | null {
  const title = session.title?.trim() || session.id;
  return buildAgentSessionTargetReference({
    kind: 'agent-session',
    label: title,
    name: title,
    sessionId: session.id,
    adapterId: session.adapterId,
    agentOptions: { role: 'peer', name: sanitizeAgentName(title) },
  });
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
    const mentionPath = isDirectory
      ? `${trimSlash(item.file.mentionPath)}/`
      : trimSlash(item.file.mentionPath);
    const name = isDirectory ? `${trimSlash(item.file.name)}/` : item.file.name;
    return buildPromptReference({
      kind: isDirectory ? 'directory' : 'file',
      label,
      name,
      token: `@${mentionPath}`,
    });
  },
};

export const BUILTIN_MENTION_SOURCES: readonly MentionSourceSpec[] = [FILES_SOURCE];

/** Build a recall reference for a Session row (used by the recall picker / legacy rows). */
export function recallReferenceForSessionItem(item: SessionAttachMentionItem): PromptReference | null {
  return buildRecallReferenceFromSession(item.session);
}
