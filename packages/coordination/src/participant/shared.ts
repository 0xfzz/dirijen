/**
 * Participant service contracts and pure dispatch-envelope helpers.
 */
import type { Dirijen } from '@dirijen/protocol';
import type { RunBudgetGate } from '../budget/service.ts';
import type { JournalService } from '../journal.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import type { CoordStore } from '../store.ts';
import type {
  AdoptRunInput,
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

export interface SessionActorLease {
  readonly participant: Participant;
  readonly token: string;
}

export interface ParticipantService extends ParticipantPort {
  /**
   * Host-only: bind a detached run to `sessionId`. Deliberately absent from the broker
   * method registry and from every agent tool, so only a person (via the host) can call it.
   */
  adopt(input: AdoptRunInput): Promise<Participant>;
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
  /**
   * Resolve the coordination actor for a session (existing attached participant
   * or a fresh origin coordinator run) and return its own scoped lease token.
   * The raw token is meant for in-process host dispatchers only.
   */
  resolveSessionActor(input: {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly allowWorkingSession?: boolean;
  }): Promise<SessionActorLease>;
  rehydrateActiveTokens(): Promise<void>;
  /** Drop cached per-session actor tokens (used when an origin run rolls over). */
  invalidateSessionCache(sessionId: string): void;
  launchOverrideForSession(sessionId: string): { env: Record<string, string> } | undefined;
  setEndpointResolver(fn: () => string | undefined): void;
  shutdown(): void;
}

export const DEFAULT_MAX_NAME_ATTEMPTS = 1000;

export interface ParticipantServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly authority: AuthorityPort;
  readonly catalog: CatalogPort;
  readonly watch: WatchService;
  readonly parentWake?: ParentWakeService;
  readonly budget?: RunBudgetGate;
  readonly dirijen?: Dirijen;
  readonly workspace?: WorkspacePort;
  readonly hooks?: CoordHooksPort;
  readonly stateDir?: string;
  readonly endpoint?: string;
  /** Host base environment for spawned children; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Default cwd when attach/origin inputs omit one; defaults to `process.cwd()`. */
  readonly cwd?: string;
  readonly now?: () => number;
  /** Collision-suffix search ceiling for generated participant names. Default 1000. */
  readonly maxNameAttempts?: number;
}

export { sanitizeSlug } from '../validation/index.ts';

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
    'MCP tools: `agent_progress({body})` | `agent_ask({body, noWait?})` | `agent_inbox({status:["pending"]})` | `agent_send({to, body})` | `agent_reply({messageId, option?, answer?})` | `agent_report({outcome:"succeeded"|"failed"|"blocked", summary})`. Load full protocol with `skill_load({name:"dirijen-agent"})` or `agent_guide({})`.',
    'CLI fallback (only when MCP tools are unavailable): `dirijen agent progress "<msg>"` | `dirijen agent ask "<q>" --wait` | `dirijen agent inbox --unread` | `dirijen agent report --outcome succeeded|failed|blocked --summary "<res>"`',
    `Budget ceiling for child spawns (if allowed): maxCostTier=${maxCostTier}.`,
    '',
    '## Assigned Brief',
    brief,
  ].join('\n');
}
