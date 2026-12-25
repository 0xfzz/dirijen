import type { CommandDefinition, CommandInterceptor, KeybindingRegistration } from './command-bus-core.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { ScopeSnapshot } from './scope-tree-core.ts';

export * from './command-bus-core.ts';

export const commandExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.command,
);

export const commandInterceptorExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.commandInterceptor,
);

export const keybindingExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.keybinding,
);

export function registerCommand(
  definition: CommandDefinition,
  options?: {
    readonly pluginId?: string;
    readonly priority?: number;
    readonly order?: number;
    readonly layer?: 'builtin' | 'user';
  },
): () => void {
  return getDefaultClientRuntime().commands.register(definition, options);
}

export function registerCommandInterceptor(
  commandId: string,
  handler: CommandInterceptor,
  options?: { readonly id?: string; readonly pluginId?: string; readonly priority?: number },
): () => void {
  return getDefaultClientRuntime().commands.intercept(commandId, handler, options);
}

export function getRegisteredCommand(commandId: string): CommandDefinition | undefined {
  return getDefaultClientRuntime().commands.get(commandId);
}

export function listRegisteredCommands(): readonly CommandDefinition[] {
  return getDefaultClientRuntime().commands.list();
}

export async function executeCommand(
  commandId: string,
  args?: unknown,
  explicitScope?: ScopeSnapshot,
): Promise<unknown> {
  return getDefaultClientRuntime().commands.execute(commandId, args, explicitScope);
}

export function registerKeybinding(
  binding: KeybindingRegistration,
  options?: { readonly pluginId?: string; readonly layer?: 'builtin' | 'user' },
): () => void {
  return getDefaultClientRuntime().commands.registerKeybinding(binding, options);
}

/**
 * Evaluate registered keybindings against a DOM or synthetic keyboard event.
 * Returns `true` when a matching command was executed.
 */
export function dispatchKeybindingEvent(event: import('./command-bus-core.ts').KeyEventLike): boolean {
  return getDefaultClientRuntime().commands.dispatchKeybindingEvent(event);
}
