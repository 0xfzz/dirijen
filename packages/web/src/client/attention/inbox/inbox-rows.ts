/**
 * Name each waiting ask for the inbox: which agent it is and where it belongs.
 * A coordination participant is named as such, with the run that spawned it.
 */
import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import type { CoordinationLineage } from '../../coordination/selectors.ts';
import { sessionListTitle } from '../../sidebar/session-title.ts';

export interface InboxRow {
  readonly ask: AttentionRequest;
  readonly agent: string;
  /** Run or workspace the agent belongs to, when known. */
  readonly origin: string | undefined;
}

export function describeInboxRows(
  waiting: readonly AttentionRequest[],
  sessions: ReadonlyMap<string, Session>,
  workspaces: readonly Workspace[],
  lineage: Pick<CoordinationLineage, 'bySessionId'>,
): InboxRow[] {
  const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  return waiting.map((ask) => {
    const session = sessions.get(ask.sessionId);
    const title = session === undefined ? 'Unknown conversation' : sessionListTitle(session);
    const workspaceName =
      session?.workspaceId === undefined ? undefined : workspaceNames.get(session.workspaceId);
    const member = lineage.bySessionId.get(ask.sessionId);
    if (member === undefined || member.parentSessionId === null) {
      return { ask, agent: title, origin: workspaceName };
    }
    const parent = sessions.get(member.parentSessionId);
    return {
      ask,
      agent: member.participant.name ?? member.participant.role,
      origin: parent === undefined ? workspaceName : `Run of ${sessionListTitle(parent)}`,
    };
  });
}
