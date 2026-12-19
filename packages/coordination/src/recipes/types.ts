import type {
  AttentionBridgePort,
  CatalogPort,
  IntegrateStrategy,
  JournalPort,
  MailboxPort,
  ParticipantId,
  ParticipantPort,
  RunPort,
  StateStorePort,
  WaitPort,
  WorkspacePort,
} from '../types.ts';

/** Recipes compose only the public primitive ports (no concrete store/transport). */
export interface RecipePorts {
  readonly runs?: RunPort;
  readonly state?: StateStorePort;
  readonly participants: ParticipantPort;
  readonly catalog: CatalogPort;
  readonly mailbox: MailboxPort;
  readonly journal: JournalPort;
  readonly wait: WaitPort;
  readonly workspace?: WorkspacePort;
  readonly attention?: AttentionBridgePort;
  readonly integrateWorkspace?: (
    participantId: ParticipantId,
    opts: {
      readonly strategy: IntegrateStrategy;
      readonly keepConflict?: boolean;
      readonly keepWorktree?: boolean;
      readonly dryRun?: boolean;
    },
  ) => Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
}
