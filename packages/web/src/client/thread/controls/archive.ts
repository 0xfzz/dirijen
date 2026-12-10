/**
 * One archive toggle, shared by every place that offers it.
 *
 * The shell sidebar and the conversation menu each had their own copy of "flip
 * `archived`, upsert, toast", which drifted in wording and in error handling. The
 * mutation and the sentence that describes it now live in one function.
 */
import type { Session } from '@dirijen/web-sdk';

/** The narrow slice of the session API this needs, so a caller can pass its client. */
export interface ArchiveClient {
  archive(id: string, body?: { archived?: boolean }): Promise<Session>;
}

export interface ArchiveToggle {
  readonly session: Session;
  /** What just happened, in the user's terms. */
  readonly note: string;
  readonly archived: boolean;
}

/** Flip a session's archived flag and describe the result. Throws the server refusal. */
export async function toggleSessionArchive(client: ArchiveClient, session: Session): Promise<ArchiveToggle> {
  const nextArchived = session.archived !== true;
  const updated = await client.archive(session.id, { archived: nextArchived });
  return {
    session: updated,
    archived: nextArchived,
    note: nextArchived ? 'Archived — history kept.' : 'Restored to the active list.',
  };
}
