import type { Session } from '@dirijen/web-sdk';

export function composerActionScope(session: Session | undefined) {
  return session
    ? { workspaceId: session.workspaceId, sessionId: session.id, surface: 'composer' }
    : { surface: 'composer' };
}
