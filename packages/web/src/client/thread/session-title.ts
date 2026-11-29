import type { Message, Session } from '../../shared/api.ts';

/**
 * A session's display name.
 *
 * Core fills `title` when the caller gave one (and never overwrites it). When it
 * did not, PLAN §11 open question 3 decides we derive one locally from the first
 * prompt — derived here, in the UI, so core keeps owning only real titles.
 */
export function sessionTitle(session: Session, messages: readonly Message[]): string {
  const title = session.title;
  if (title !== undefined && title.trim() !== '') return title.trim();

  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const block of message.blocks) {
      if (block.type !== 'text') continue;
      const firstLine = block.text.trim().split('\n')[0]?.trim() ?? '';
      if (firstLine === '') continue;
      return firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
    }
  }

  return 'Untitled conversation';
}

/** The one-word state a session shows, in the shell's vocabulary. */
export function sessionStateLabel(state: Session['state']): string {
  switch (state) {
    case 'starting':
      return 'starting';
    case 'idle':
      return 'idle';
    case 'working':
      return 'working';
    case 'blocked':
      return 'needs you';
    case 'done':
      return 'done';
    case 'cancelled':
      return 'cancelled';
    case 'exited':
      return 'exited';
    case 'errored':
      return 'error';
    case 'unknown':
      return 'unknown';
  }
}

/** A running turn: the composer offers Stop instead of Send. */
export function sessionIsBusy(state: Session['state']): boolean {
  return state === 'working' || state === 'starting';
}
