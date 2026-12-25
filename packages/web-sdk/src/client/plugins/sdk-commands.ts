import type { ActionContributionSpec } from './actions.ts';
import type { CommandDefinition, CommandInterceptor, KeybindingRegistration } from './command-bus.ts';
import type { CapabilityToken, ScopeSnapshot } from './scope-tree.ts';
import type { SdkFactoryContext } from './sdk-build.ts';
import type { ClientPluginSdk } from './sdk-types.ts';

export type ScopesApi = ClientPluginSdk['scopes'];

/** Scoped capability resolution/provision namespace factory. */
export function createScopesApi(ctx: SdkFactoryContext): ScopesApi {
  const { runtime, gate, track } = ctx;
  return {
    active: () => runtime.scopes.active(),
    resolve: <TCapability>(token: CapabilityToken<TCapability>, explicitScope?: ScopeSnapshot) =>
      runtime.scopes.resolve(token, explicitScope),
    provide: <TCapability>(
      token: CapabilityToken<TCapability>,
      scope: ScopeSnapshot,
      instance: TCapability,
    ) => {
      if (!gate.requireFeature('scopes.provide')) return gate.withheld;
      return track(runtime.scopes.provide(token, scope, instance));
    },
  };
}

export type CommandsApi = ClientPluginSdk['commands'];

/** Command registration, interception, execution, and listing namespace factory. */
export function createCommandsApi(ctx: SdkFactoryContext): CommandsApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    register: (
      definition: CommandDefinition,
      opts?: { readonly priority?: number; readonly order?: number },
    ) => {
      if (!gate.requireFeature('commands.register')) return gate.withheld;
      return track(
        runtime.commands.register(definition, {
          pluginId,
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
          ...(opts?.order !== undefined ? { order: opts.order } : {}),
        }),
      );
    },
    intercept: (
      commandId: string,
      handler: CommandInterceptor,
      opts?: { readonly id?: string; readonly priority?: number },
    ) => {
      if (!gate.requireFeature('commands.intercept')) return gate.withheld;
      return track(
        runtime.commands.intercept(commandId, handler, {
          pluginId,
          ...(opts?.id !== undefined ? { id: opts.id } : {}),
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
        }),
      );
    },
    execute: (commandId, args, explicitScope) => runtime.commands.execute(commandId, args, explicitScope),
    list: () => runtime.commands.list(),
  };
}

export type KeybindingsApi = ClientPluginSdk['keybindings'];

/** Keybinding registration namespace factory. */
export function createKeybindingsApi(ctx: SdkFactoryContext): KeybindingsApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    register: (binding: KeybindingRegistration) => {
      if (!gate.requireFeature('keybindings.register')) return gate.withheld;
      return track(runtime.commands.registerKeybinding(binding, { pluginId }));
    },
  };
}

export type ActionsApi = ClientPluginSdk['actions'];

/** Command-backed action contribution namespace factory. */
export function createActionsApi(ctx: SdkFactoryContext): ActionsApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    contribute: (spec: ActionContributionSpec, opts?: { readonly priority?: number }) => {
      if (!gate.requireFeature('actions.contribute')) return gate.withheld;
      return track(
        runtime.actions.register(spec, {
          pluginId,
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
        }),
      );
    },
  };
}
