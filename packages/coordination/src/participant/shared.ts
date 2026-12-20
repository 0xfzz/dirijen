/**
 * Participant service contracts and pure dispatch-envelope helpers.
 */
import type { Dirijen } from '@dirijen/protocol';
import type { JournalService } from '../journal.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import type { CoordStore } from '../store.ts';
import type {
  AuthorityPort,
  CatalogPort,
  CoordHooksPort,
  MailboxPort,
  Participant,
  ParticipantId,
  ParticipantPort,
  WorkspacePort,
} from '../types.ts';
import type { WatchService } from '../watch.ts';

export interface ParticipantService extends ParticipantPort {
  promoteNextQueued(rootId: ParticipantId): Promise<void>;
  /**
   * Ensure this origin web session owns a unique coordination run root and is
   * attached as its root-scoped coordinator with launch env cached.
   */
  ensureOriginRun(input: {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly name?: string;
    readonly allowWorkingSession?: boolean;
  }): Promise<Participant>;
  rehydrateActiveTokens(): Promise<void>;
  launchOverrideForSession(sessionId: string): { env: Record<string, string> } | undefined;
  setEndpointResolver(fn: () => string | undefined): void;
  shutdown(): void;
}

export interface ParticipantServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly authority: AuthorityPort;
  readonly catalog: CatalogPort;
  readonly watch: WatchService;
  readonly parentWake?: ParentWakeService;
  readonly dirijen?: Dirijen;
  readonly workspace?: WorkspacePort;
  readonly hooks?: CoordHooksPort;
  readonly stateDir?: string;
  readonly endpoint?: string;
  readonly now?: () => number;
}

export function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'agent';
}

export function buildDispatchEnvelope(participant: Participant, brief: string, maxCostTier: string): string {
  const label = participant.name ? `${participant.role} (${participant.name})` : participant.role;
  const modelInfo = participant.model
    ? `${participant.adapterId ?? 'adapter'}:${participant.model}`
    : (participant.adapterId ?? 'fixed');
  const profilePart = participant.profileId ? ` profile=${participant.profileId}` : '';
  const costPart = participant.costTier ? ` cost=${participant.costTier}` : '';
  const wsPart = participant.workspace ? ` worktree=${participant.workspace.worktreePath}` : '';

  return [
    `[Dirijen Agent] role="${label}" id=${participant.id} root=${participant.rootId}${profilePart} model=${modelInfo}${costPart}${wsPart}`,
    'CLI verbs: `dirijen agent progress "<msg>"` | `dirijen agent ask "<q>" --wait` | `dirijen agent inbox --unread` | `dirijen agent report --outcome succeeded|failed|blocked --summary "<res>"`',
    `Budget ceiling for child spawns (if allowed): maxCostTier=${maxCostTier}.`,
    '',
    '## Assigned Brief',
    brief,
  ].join('\n');
}
