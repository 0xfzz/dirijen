/**
 * The titles of the chats on the other end of delegations.
 */
import type { Dirijen } from '@dirijen/protocol';
import type { ClientState } from '../client-state.ts';

export async function chatTitles(
  dirijen: Dirijen,
  clientState: Pick<ClientState, 'decorateSession'>,
  sessionIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const titles = new Map<string, string>();
  for (const sessionId of sessionIds) {
    try {
      const title = clientState.decorateSession(await dirijen.sessions.get(sessionId)).title;
      if (title !== undefined && title.trim() !== '') titles.set(sessionId, title);
    } catch {
      // The chat was deleted; its id still names it.
    }
  }
  return titles;
}
