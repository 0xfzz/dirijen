/**
 * The public `Dirijen` surface (interface B), as a Facade over the composed parts.
 *
 * Every method delegates; nothing here decides anything. Keeping it apart from
 * the composition root means the root only wires, and this file only adapts the
 * synchronous internals to the async public contract.
 */
import type { Decision, Dirijen, DirijenOptions, PolicyIntent, Turn } from './contract/api.ts';
import type { AttentionOutcome } from './contract/attention.ts';
import type { EventFilter } from './contract/events.ts';
import type { AttentionRouter } from './core/attention.ts';
import type { Bus } from './core/bus.ts';
import type { CoreCtx } from './core/ctx.ts';
import { DirijenError, WorkspaceNotFoundError } from './core/errors.ts';
import type { PolicyEngine } from './core/policy.ts';
import { type Registry, toAdapterInfo } from './core/registry.ts';
import type { Sessions } from './core/sessions.ts';
import type { Store } from './core/store.ts';

export interface FacadeParts {
  ctx: CoreCtx;
  store: Store;
  bus: Bus;
  router: AttentionRouter;
  registry: Registry;
  policy: PolicyEngine;
  sessions: Sessions;
  env: DirijenOptions['env'];
}

export function createFacade(parts: FacadeParts): Dirijen {
  const { ctx, store, bus, router, registry, policy, sessions } = parts;
  const opts = { env: parts.env };

  return {
    adapters: {
      async list() {
        return registry.infos();
      },
      async get(id) {
        const adapter = registry.get(id);
        return toAdapterInfo(adapter, registry.sourceOf(adapter.id), await adapter.probe(opts.env));
      },
      async register(adapter) {
        registry.register(adapter, 'user');
      },
      async models(id, modelOpts) {
        return sessions.models(id, modelOpts);
      },
      async listNative(id, listOpts) {
        return sessions.listNative(id, listOpts);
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
        return adapter.login(loginOpts);
      },
    },

    workspaces: {
      async create(init) {
        return sessions.ensureWorkspace(init.cwd, init.name);
      },
      async list() {
        return store.allWorkspaces();
      },
      async get(id) {
        const workspace = store.getWorkspace(id);
        if (!workspace) throw new WorkspaceNotFoundError(id);
        return workspace;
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
      async steer(id, text) {
        return sessions.steer(id, text);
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
      async rename(id, title) {
        return sessions.rename(id, title);
      },
      async archive(id, archived) {
        return sessions.archive(id, archived);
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
      async export(id, format) {
        return sessions.export(id, format);
      },
      async seen(id) {
        return sessions.seen(id);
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
      async load(file) {
        policy.loadJson(await ctx.fs.read(file), file);
      },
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
    },

    async close() {
      await sessions.dispose();
      router.expireAllPending('runtime closing');
      bus.close();
      await store.close();
    },
  };
}
