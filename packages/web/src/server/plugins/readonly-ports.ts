/**
 * Read-only facades handed to plugins.
 *
 * The kernel's `ClientState` and `AuthService` expose mutating methods
 * (`deleteWorkspace`, `login`, …). Plugins get only these explicit wrappers, so
 * a plugin cannot reach a mutator at runtime by casting the structural type.
 */

import type { PluginAuthService, PluginClientState } from '@dirijen/web-sdk/server';
import type { AuthService } from '../auth.ts';
import type { ClientState } from '../client-state.ts';

export function createPluginClientState(state: ClientState): PluginClientState {
  return Object.freeze({
    listWorkspaces: () => state.listWorkspaces(),
    getWorkspace: (id) => state.getWorkspace(id),
    listPanes: () => state.listPanes(),
    getPane: (id) => state.getPane(id),
    sessionIdsInWorkspace: (workspaceId) => state.sessionIdsInWorkspace(workspaceId),
    getDraft: (sessionId) => state.getDraft(sessionId),
    listPromptHistory: (opts) => state.listPromptHistory(opts),
    isAttachmentReferenced: (attachmentId) => state.isAttachmentReferenced(attachmentId),
    decorateSession: (session) => state.decorateSession(session),
    listSessions: (sessions, filter) => state.listSessions([...sessions], filter),
    decorateMessages: (sessionId, messages) => state.decorateMessages(sessionId, messages),
    coordination: state.coordination,
  } satisfies PluginClientState);
}

export function createPluginAuthService(auth: AuthService): PluginAuthService {
  return Object.freeze({
    get enabled() {
      return auth.enabled;
    },
  });
}
