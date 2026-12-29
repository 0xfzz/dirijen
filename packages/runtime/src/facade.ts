/**
 * The public `Dirijen` surface (interface B), as a Facade over the composed parts.
 *
 * Every method delegates; nothing here decides anything. Keeping it apart from
 * the composition root means the root only wires, and this file only adapts the
 * synchronous internals to the async public contract.
 */

import type {
  AdapterCtx,
  AttentionOutcome,
  Decision,
  Dirijen,
  DirijenOptions,
  EventFilter,
  PolicyIntent,
  QuotaWindow,
  Turn,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { AttentionRouter } from './attention.ts';
import type { Bus } from './bus.ts';
import { RUNTIME_DEFAULTS } from './defaults.ts';
import { createReadOnlyFacade } from './facade-readonly.ts';
import type { PolicyEngine } from './policy.ts';
import { type Registry, toAdapterInfo } from './registry.ts';
import type { Sessions } from './sessions/sessions.ts';
import type { Store } from './store.ts';

export interface FacadeParts {
  ctx: AdapterCtx;
  store: Store;
  bus: Bus;
  router: AttentionRouter;
  registry: Registry;
  policy: PolicyEngine;
  sessions: Sessions;
  env: DirijenOptions['env'];
  /** Guard the returned facade with the read-only capability. */
  readOnly?: boolean;
  /** Release host-scoped resources once sessions are disposed. */
  onClose?: () => void;
}

/**
 * How long a no-turn quota reading stays fresh. Reading one can spawn a
 * harness process or call a provider endpoint, so a panel opened, closed and
 * reopened in quick succession must not pay that cost (or spawn storm) per
 * open. Register/unregister/refresh/login drop the entry.
 */
const QUOTA_CACHE_MS = RUNTIME_DEFAULTS.quota.cacheMs;

export function createFacade(parts: FacadeParts): Dirijen {
  const { ctx, store, bus, router, registry, policy, sessions } = parts;
  const readOnly = parts.readOnly === true || store.readonly === true;
  const opts = { env: parts.env };
  const quotaCache = new Map<string, { at: number; windows: Promise<QuotaWindow[]> }>();
  const quotaGen = new Map<string, number>();
  const invalidateQuota = (id: string): void => {
    quotaCache.delete(id);
    quotaGen.set(id, (quotaGen.get(id) ?? 0) + 1);
  };

  const facade: Dirijen = {
    adapters: {
      async list() {
        return registry.infos();
      },
      async get(id) {
        const adapter = registry.get(id);
        return toAdapterInfo(adapter, registry.sourceOf(adapter.id), await adapter.probe(opts.env));
      },
      async refresh(id) {
        const adapter = registry.get(id);
        invalidateQuota(id);
        await sessions.detachAdapter(id, { force: false });
        sessions.invalidateModels(id);
        const probe = await adapter.probe(opts.env);
        bus.publishRuntime({ type: 'adapter.probed', adapterId: id, probe }, null);
        return toAdapterInfo(adapter, registry.sourceOf(adapter.id), probe);
      },
      async register(adapter, registerOpts = {}) {
        const known = registry.has(adapter.id);
        const source = registerOpts.source ?? (known ? registry.sourceOf(adapter.id) : 'user');
        const active = sessions.list({
          adapterId: adapter.id,
          state: ['starting', 'working', 'blocked'],
        });
        if (active.length > 0 && registerOpts.replaceActive === false) {
          throw new DirijenError(
            'INVALID_STATE',
            `adapter '${adapter.id}' has ${active.length} active session(s)`,
            'Interrupt them first, or register with replaceActive: true to keep the running turns on the previous configuration.',
          );
        }
        // An open handle still drives the OLD binary/argv/env; close the idle ones
        // so the next turn opens with the configuration just registered.
        invalidateQuota(adapter.id);
        await sessions.detachAdapter(adapter.id, { force: false });
        registry.register(adapter, source);
        sessions.invalidateModels(adapter.id);
        bus.publishRuntime({ type: 'adapter.registered', adapterId: adapter.id, source }, null);
      },
      async unregister(id, unregisterOpts = {}) {
        if (!registry.has(id)) return false;
        const active = sessions.list({ adapterId: id, state: ['starting', 'working', 'blocked'] });
        if (active.length > 0 && !unregisterOpts.force) {
          throw new DirijenError(
            'INVALID_STATE',
            `adapter '${id}' has active sessions`,
            'Interrupt or close active sessions before disabling or removing this harness.',
          );
        }
        invalidateQuota(id);
        await sessions.detachAdapter(id, { force: true });
        sessions.invalidateModels(id);
        registry.unregister(id);
        bus.publishRuntime({ type: 'adapter.unregistered', adapterId: id }, null);
        return true;
      },
      async models(id, modelOpts) {
        return sessions.models(id, modelOpts);
      },
      async quota(id) {
        const adapter = registry.get(id);
        const readQuota = adapter.quota;
        if (!readQuota) return [];
        const cached = quotaCache.get(id);
        if (cached && ctx.clock.now() - cached.at < QUOTA_CACHE_MS) return cached.windows;
        const gen = quotaGen.get(id) ?? 0;
        let windows!: Promise<QuotaWindow[]>;
        windows = (async (): Promise<QuotaWindow[]> => {
          try {
            const result = await readQuota(opts.env);
            if ((quotaGen.get(id) ?? 0) !== gen && quotaCache.get(id)?.windows === windows) {
              quotaCache.delete(id);
            }
            return result;
          } catch (error) {
            if (quotaCache.get(id)?.windows === windows) {
              quotaCache.delete(id);
            }
            ctx.log.warn({ msg: 'reading quota failed', adapter: id, error: String(error) });
            return [];
          }
        })();
        quotaCache.set(id, { at: ctx.clock.now(), windows });
        return windows;
      },
      async listNative(id, listOpts) {
        return sessions.listNative(id, listOpts);
      },
      async commands(id, cmdOpts) {
        return sessions.adapterCommands(id, cmdOpts);
      },
      async mcpServers(id, mcpOpts) {
        return sessions.adapterMcpServers(id, mcpOpts);
      },
      async inspectIntegrations(id, inspectOpts) {
        return sessions.inspectIntegrations(id, inspectOpts);
      },
      async installIntegration(id, installOpts) {
        return sessions.installIntegration(id, installOpts);
      },
      async login(id, loginOpts) {
        const adapter = registry.get(id);
        if (!adapter.login) {
          throw new DirijenError(
            'INVALID_STATE',
            `adapter '${id}' has no login flow`,
            'capabilities.login is false for this harness.',
          );
        }
        const result = await adapter.login(loginOpts);
        if (result.ok) {
          invalidateQuota(id);
          await sessions.detachAdapter(id, { force: false });
          sessions.invalidateModels(id);
          const probe = await adapter.probe(opts.env);
          bus.publishRuntime({ type: 'adapter.probed', adapterId: id, probe }, null);
        }
        return result;
      },
    },

    sessions: {
      async create(init) {
        return sessions.create(init);
      },
      async get(id) {
        return sessions.get(id);
      },
      async list(filter) {
        return sessions.list(filter);
      },
      async prompt(id, prompt, promptOpts): Promise<Turn> {
        return sessions.prompt(id, prompt, promptOpts);
      },
      async setModel(id, model) {
        return sessions.setModel(id, model);
      },
      async setMode(id, permissionMode) {
        return sessions.setMode(id, permissionMode);
      },
      async setEffort(id, effort) {
        return sessions.setEffort(id, effort);
      },
      async commands(id) {
        return sessions.commands(id);
      },
      async fork(id, init) {
        return sessions.fork(id, init);
      },
      async resumeLatest(filter) {
        return sessions.resumeLatest(filter);
      },
      async interrupt(id) {
        return sessions.interrupt(id);
      },
      async steer(id, text, opts) {
        return sessions.steer(id, text, opts);
      },
      async compact(id) {
        return sessions.compact(id);
      },
      async rollback(id, turnId) {
        return sessions.rollback(id, turnId);
      },
      async nativeHistory(id, pageOpts) {
        return sessions.nativeHistory(id, pageOpts);
      },
      async importNative(adapterId, nativeId, init) {
        return sessions.importNative(adapterId, nativeId, init);
      },
      async setConfig(id, optionId, value) {
        return sessions.setConfig(id, optionId, value);
      },
      async shell(id, command) {
        return sessions.shell(id, command);
      },
      async stopTask(id, taskId) {
        return sessions.stopTask(id, taskId);
      },
      async mcpServers(id, mcpOpts) {
        return sessions.mcpServers(id, mcpOpts);
      },
      async prepare(id, prepareOpts) {
        return sessions.prepare(id, prepareOpts);
      },
      async delete(id) {
        return sessions.delete(id);
      },
      async resume(id) {
        return sessions.resume(id);
      },
      async close(id) {
        return sessions.close(id);
      },
      async messages(id, messageOpts) {
        return sessions.messages(id, messageOpts);
      },
      async search(query) {
        return sessions.search(query);
      },
      async recall(id, digestOpts) {
        return sessions.recall(id, digestOpts);
      },
      async view(id, viewOpts) {
        return sessions.view(id, viewOpts);
      },
      async resolvePointer(pointer, resolveOpts) {
        return sessions.resolvePointer(pointer, resolveOpts);
      },
      async recallPreview(id, previewOpts) {
        return sessions.recallPreview(id, previewOpts);
      },
      async recallStats() {
        return sessions.recallStats();
      },
      async rebuildRecallIndex() {
        return sessions.rebuildRecallIndex();
      },
      async snapshot(id, messageOpts) {
        return sessions.snapshot(id, messageOpts);
      },
    },

    attention: {
      async list(filter) {
        return router.list(filter);
      },
      async answer(id, requestId, generation, outcome: AttentionOutcome) {
        return router.answer(id, requestId, generation, outcome, 'consumer');
      },
    },

    policy: {
      add(rules) {
        policy.add(rules, 'inline');
      },
      async explain(intent: PolicyIntent): Promise<Decision> {
        return policy.explain(intent);
      },
    },

    events: {
      subscribe(filter?: EventFilter) {
        return bus.subscribe(filter);
      },
      /** The whole log, unflattened — same items, filter and order as `subscribe`. */
      async history(filter?: EventFilter) {
        return bus.history(filter);
      },
      /** The same replay, for a caller that only wants harness events. */
      async agentHistory(filter?: EventFilter) {
        return bus.agentHistory(filter);
      },
      async lastSeq(sessionId?: string) {
        return bus.lastSeqFor(sessionId ?? null);
      },
    },

    async close() {
      // A read-only observer must not expire pending requests (that mutates
      // in-memory records and publishes `attention.expired`) or dispose live
      // handles; it only releases its bus and database connection.
      if (!readOnly) {
        await sessions.dispose();
        router.expireAllPending('runtime closing');
      }
      bus.close();
      await store.close();
      parts.onClose?.();
    },
  };

  return readOnly ? createReadOnlyFacade(facade) : facade;
}
