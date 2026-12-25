/**
 * Generalized `CommandBus` (`sdk.commands`) and `KeybindingRegistry`
 * (`sdk.keybindings`) enabling any command or keyboard shortcut across the shell
 * or plugins to be registered, inspected, executed, and intercepted uniformly.
 * Each client runtime owns its command/interceptor/keybinding points.
 */

import type { ReactNode } from 'react';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';
import type { HostStore, HostStoreSnapshot } from './host-store-core.ts';
import type { ScopeRuntime, ScopeSnapshot } from './scope-tree-core.ts';

export interface CommandContext {
  readonly commandId: string;
  readonly args?: unknown;
  readonly scope: ScopeSnapshot;
  readonly state: HostStoreSnapshot;
}

export interface CommandDefinition {
  readonly id: string;
  readonly title: string;
  readonly category?: string | undefined;
  readonly icon?: ReactNode | ((size?: number) => ReactNode) | undefined;
  readonly description?: string | undefined;
  readonly when?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
  readonly handler: (ctx: CommandContext) => unknown | Promise<unknown>;
}

export type CommandInterceptor = (
  ctx: CommandContext,
  next: (nextCtx?: CommandContext) => Promise<unknown>,
) => unknown | Promise<unknown>;

export interface CommandInterceptorSpec {
  readonly commandId: string;
  readonly handler: CommandInterceptor;
}

export interface KeybindingRegistration {
  readonly id?: string | undefined;
  readonly commandId: string;
  /** Accelerator chord like `'mod+k'`, `'mod+b'`, `'alt+1'`, `'mod+shift+p'`. */
  readonly key: string;
  readonly args?: unknown;
  readonly allowInInput?: boolean | undefined;
  readonly when?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
  readonly priority?: number | undefined;
}

export interface KeyEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: EventTarget | null;
}

export interface CommandPoints {
  readonly command: ExtensionPoint<CommandDefinition>;
  readonly commandInterceptor: ExtensionPoint<CommandInterceptorSpec>;
  readonly keybinding: ExtensionPoint<KeybindingRegistration>;
}

export interface CommandRuntime {
  readonly points: CommandPoints;
  register(
    definition: CommandDefinition,
    options?: {
      readonly pluginId?: string;
      readonly priority?: number;
      readonly order?: number;
      readonly layer?: 'builtin' | 'user';
    },
  ): () => void;
  intercept(
    commandId: string,
    handler: CommandInterceptor,
    options?: { readonly id?: string; readonly pluginId?: string; readonly priority?: number },
  ): () => void;
  execute(commandId: string, args?: unknown, explicitScope?: ScopeSnapshot): Promise<unknown>;
  get(commandId: string): CommandDefinition | undefined;
  list(): readonly CommandDefinition[];
  registerKeybinding(
    binding: KeybindingRegistration,
    options?: { readonly pluginId?: string; readonly layer?: 'builtin' | 'user' },
  ): () => void;
  dispatchKeybindingEvent(event: KeyEventLike): boolean;
  dispose(): void;
}

export function createCommandExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<CommandDefinition> {
  return registry.create<CommandDefinition>({
    id: 'app.command',
    capability: 'commands:register',
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  });
}

export function createCommandInterceptorExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<CommandInterceptorSpec> {
  return registry.create<CommandInterceptorSpec>({
    id: 'app.commandInterceptor',
    capability: 'commands:register',
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.seq - b.seq,
  });
}

export function createKeybindingExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<KeybindingRegistration> {
  return registry.create<KeybindingRegistration>({
    id: 'app.keybinding',
    capability: 'commands:register',
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.seq - b.seq,
  });
}

export function createCommandRuntime(options: {
  readonly points: CommandPoints;
  readonly hostStore: HostStore;
  readonly scopes: Pick<ScopeRuntime, 'active'>;
}): CommandRuntime {
  const { points, hostStore, scopes } = options;

  const runtime: CommandRuntime = {
    points,
    register(definition, registerOptions) {
      return points.command.contribute({
        id: definition.id,
        pluginId: registerOptions?.pluginId ?? 'plugin',
        layer: registerOptions?.layer ?? 'user',
        priority: registerOptions?.priority ?? 0,
        order: registerOptions?.order ?? 100,
        spec: definition,
      });
    },
    intercept(commandId, handler, interceptOptions) {
      return points.commandInterceptor.contribute({
        ...(interceptOptions?.id !== undefined ? { id: interceptOptions.id } : {}),
        pluginId: interceptOptions?.pluginId ?? 'plugin',
        priority: interceptOptions?.priority ?? 0,
        spec: { commandId, handler },
      });
    },
    get(commandId) {
      return points.command.find(commandId)?.spec;
    },
    list() {
      return points.command.resolved().map((entry) => entry.spec);
    },
    async execute(commandId, args, explicitScope) {
      const definition = runtime.get(commandId);
      if (definition === undefined) return undefined;
      const scope = explicitScope ?? scopes.active();
      const state = hostStore.getState();
      if (definition.when !== undefined && !definition.when(scope, state)) {
        return undefined;
      }

      const interceptors = points.commandInterceptor
        .resolved()
        .filter((entry) => entry.spec.commandId === commandId || entry.spec.commandId === '*');

      const initialCtx: CommandContext = { commandId, args, scope, state };
      const dispatch = async (index: number, currentCtx: CommandContext): Promise<unknown> => {
        const interceptor = interceptors[index];
        if (interceptor === undefined) {
          return definition.handler(currentCtx);
        }
        let calledNext = false;
        let nextPromise: Promise<unknown> | undefined;
        const next = (overrideCtx?: CommandContext): Promise<unknown> => {
          calledNext = true;
          nextPromise ??= dispatch(index + 1, overrideCtx ?? currentCtx);
          return nextPromise;
        };
        const result = await interceptor.spec.handler(currentCtx, next);
        if (result !== undefined) return result;
        if (calledNext) return nextPromise;
        return undefined;
      };

      return dispatch(0, initialCtx);
    },
    registerKeybinding(binding, bindingOptions) {
      return points.keybinding.contribute({
        ...(binding.id !== undefined ? { id: binding.id } : {}),
        pluginId: bindingOptions?.pluginId ?? 'plugin',
        layer: bindingOptions?.layer ?? 'user',
        priority: binding.priority ?? 0,
        spec: binding,
      });
    },
    dispatchKeybindingEvent(event) {
      if (event.defaultPrevented) return false;
      const inInput = isEditableElement(event.target);
      const scope = scopes.active();
      const state = hostStore.getState();

      for (const entry of points.keybinding.resolved()) {
        const spec = entry.spec;
        if (!matchesKeybinding(event, spec.key)) continue;
        if (inInput && spec.allowInInput === false) continue;
        if (spec.when !== undefined && !spec.when(scope, state)) continue;
        void runtime.execute(spec.commandId, spec.args, scope);
        return true;
      }
      return false;
    },
    dispose() {
      points.command.dispose();
      points.commandInterceptor.dispose();
      points.keybinding.dispose();
    },
  };
  return runtime;
}

function normalizeChord(chord: string): {
  readonly mod: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly key: string;
} {
  const parts = chord
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  let mod = false;
  let alt = false;
  let shift = false;
  let key = '';
  for (const part of parts) {
    if (part === 'mod' || part === 'cmd' || part === 'ctrl' || part === 'meta') mod = true;
    else if (part === 'alt' || part === 'option') alt = true;
    else if (part === 'shift') shift = true;
    else key = part;
  }
  return { mod, alt, shift, key };
}

function isEditableElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function matchesKeybinding(event: KeyEventLike, chord: string): boolean {
  const parsed = normalizeChord(chord);
  const eventMod = event.metaKey || event.ctrlKey;
  if (eventMod !== parsed.mod) return false;
  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;
  return event.key.toLowerCase() === parsed.key;
}
