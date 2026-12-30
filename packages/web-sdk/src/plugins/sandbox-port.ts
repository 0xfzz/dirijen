/**
 * P3-3 strategic hook: narrow execution-isolation port for server plugins.
 *
 * Today server plugins run in-process (`enforced: false`) under explicit
 * operator approval (`trust.ts`). A future Bun Worker or subprocess runner
 * implements `PluginSandboxPort` over capability-checked RPC so declared
 * capabilities become runtime-enforced without changing plugin loaders.
 */
import type { PluginCapability } from './manifest.ts';

export type PluginSandboxMode = 'in-process' | 'worker' | 'subprocess';

export interface PluginSandboxDescriptor {
  readonly pluginId: string;
  readonly entryPath: string;
  readonly capabilities: readonly PluginCapability[];
}

export interface PluginSandboxHandle {
  readonly pluginId: string;
  readonly mode: PluginSandboxMode;
  readonly enforced: boolean;
  invoke<T = unknown>(method: string, args: readonly unknown[]): Promise<T>;
  dispose(): Promise<void>;
}

export interface PluginSandboxPort {
  readonly mode: PluginSandboxMode;
  /** True only when capabilities are isolated by an OS/process/worker boundary. */
  readonly enforced: boolean;
  load(descriptor: PluginSandboxDescriptor): Promise<PluginSandboxHandle>;
}

/**
 * Wrap a granted capability set in a guard for sandbox RPC dispatchers.
 * Throws if a sandboxed plugin invokes an operation outside its granted set.
 */
export function assertSandboxCapability(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  required: PluginCapability,
): void {
  if (!granted.has(required)) {
    throw new Error(`plugin "${pluginId}" denied capability "${required}" by sandbox boundary`);
  }
}
