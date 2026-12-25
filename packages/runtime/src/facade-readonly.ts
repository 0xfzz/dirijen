/**
 * Read-only capability guard for the public `Dirijen` facade.
 *
 * `createDirijenReadOnly` opens existing state as a concurrent observer. The
 * store already refuses writes, but the facade sits in front of the live bus,
 * router, policy engine, registry and session manager: without this guard a
 * mutator would still spawn harnesses, change in-memory records, and publish
 * events that the read-only store silently drops.
 *
 * Policy (documented in `runtime.ts` and the package README):
 * - reads delegate unchanged;
 * - mutators that can truthfully no-op (settings, runs, cleanup, registry
 *   writes, policy adds, attention answers) return without side effects;
 * - operations that would have to return newly created state (session
 *   create/fork/import/resumeLatest and prompt) reject with a typed
 *   `INVALID_STATE` error naming the read-only capability.
 */

import type { Dirijen } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';

const readOnlyRejection = (action: string): DirijenError =>
  new DirijenError(
    'INVALID_STATE',
    `cannot ${action}: runtime is read-only`,
    'Open a writable runtime (createDirijen) to mutate state; read-only observers never invoke adapters or publish events.',
  );

export function createReadOnlyFacade(inner: Dirijen): Dirijen {
  return {
    adapters: {
      list: () => inner.adapters.list(),
      get: (id) => inner.adapters.get(id),
      async refresh(id) {
        const info = (await inner.adapters.list()).find((entry) => entry.id === id);
        // Missing ids still throw ADAPTER_NOT_FOUND from the inner read; a
        // known adapter is returned unchanged without re-probing or publishing.
        if (!info) return inner.adapters.get(id);
        return info;
      },
      async register() {
        // No-op: the registry is shared read-only state for an observer.
      },
      async unregister() {
        return false;
      },
      models: (id, opts) => inner.adapters.models(id, opts),
      async quota(id) {
        // Confirm the adapter exists without invoking `adapter.quota` (which may
        // spawn a harness process or call a provider endpoint).
        const info = (await inner.adapters.list()).find((entry) => entry.id === id);
        if (!info) return inner.adapters.get(id).then(() => []);
        return [];
      },
      async login() {
        return { ok: false, detail: 'runtime is read-only' };
      },
      listNative: (id, opts) => inner.adapters.listNative(id, opts),
      commands: (id, opts) => inner.adapters.commands(id, opts),
      mcpServers: (id, opts) => inner.adapters.mcpServers(id, opts),
      inspectIntegrations: (id, opts) => inner.adapters.inspectIntegrations(id, opts),
      async installIntegration(_id, opts) {
        return {
          id: opts.target.id,
          kind: opts.target.kind,
          installed: false,
          supported: false,
          detail: 'runtime is read-only',
        };
      },
    },

    sessions: {
      async create() {
        throw readOnlyRejection('create a session');
      },
      get: (id) => inner.sessions.get(id),
      list: (filter) => inner.sessions.list(filter),
      async prompt() {
        throw readOnlyRejection('submit a prompt');
      },
      async setModel(id) {
        return inner.sessions.get(id);
      },
      async setMode(id) {
        return inner.sessions.get(id);
      },
      async setEffort(id) {
        return inner.sessions.get(id);
      },
      commands: (id) => inner.sessions.commands(id),
      async fork() {
        throw readOnlyRejection('fork a session');
      },
      async resumeLatest() {
        throw readOnlyRejection('resume a session');
      },
      async interrupt() {},
      async steer() {},
      async resume(id) {
        return inner.sessions.get(id);
      },
      async close() {},
      messages: (id, opts) => inner.sessions.messages(id, opts),
      search: (query) => inner.sessions.search(query),
      recall: (id, opts) => inner.sessions.recall(id, opts),
      view: (id, opts) => inner.sessions.view(id, opts),
      resolvePointer: (pointer, opts) => inner.sessions.resolvePointer(pointer, opts),
      recallPreview: (id, opts) => inner.sessions.recallPreview(id, opts),
      recallStats: () => inner.sessions.recallStats(),
      async rebuildRecallIndex() {
        return inner.sessions.recallStats();
      },
      snapshot: (id, opts) => inner.sessions.snapshot(id, opts),
      async compact() {
        return { status: 'unknown' };
      },
      async rollback() {},
      async importNative() {
        throw readOnlyRejection('import a native session');
      },
      nativeHistory: (id, opts) => inner.sessions.nativeHistory(id, opts),
      async setConfig(id) {
        return inner.sessions.get(id);
      },
      async shell() {},
      async stopTask() {},
      mcpServers: (id, opts) => inner.sessions.mcpServers(id, opts),
      async prepare(id) {
        return inner.sessions.get(id);
      },
      async delete() {},
    },

    attention: {
      list: (filter) => inner.attention.list(filter),
      async answer() {
        return 'not_supported';
      },
    },

    policy: {
      add() {
        // No-op: policy rules are an in-memory write.
      },
      explain: (intent) => inner.policy.explain(intent),
    },

    events: {
      subscribe: (filter) => inner.events.subscribe(filter),
      history: (filter) => inner.events.history(filter),
      agentHistory: (filter) => inner.events.agentHistory(filter),
      lastSeq: (sessionId) => inner.events.lastSeq(sessionId),
    },

    async close() {
      await inner.close();
    },
  };
}
