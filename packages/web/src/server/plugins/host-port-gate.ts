/**
 * Pure capability gate around `PluginHostPorts` (no Node/Bun imports).
 *
 * Kept separate from the concrete `host-ports.ts` adapters so it can be
 * imported directly by formal models and unit tests with fake ports.
 */
import type { PluginCapability } from '@dirijen/web-sdk';
import type { PluginHostPorts } from '@dirijen/web-sdk/server';

function gatePort<T extends object>(
  cap: PluginCapability,
  label: string,
  port: T,
  assertCap: (capability: PluginCapability, action: string) => void,
): T {
  const gated: Record<string, unknown> = {};
  for (const key of Object.keys(port)) {
    const value = (port as Record<string, unknown>)[key];
    if (typeof value === 'function') {
      gated[key] = (...args: unknown[]) => {
        assertCap(cap, `call host.${label}.${key}`);
        return (value as (...callArgs: unknown[]) => unknown).apply(port, args);
      };
    } else {
      Object.defineProperty(gated, key, {
        enumerable: true,
        get() {
          assertCap(cap, `read host.${label}.${key}`);
          return (port as Record<string, unknown>)[key];
        },
      });
    }
  }
  return gated as T;
}

/**
 * Wrap host ports so every process/env call requires `host:process`, every
 * filesystem/path call requires `host:fs`, and every network call requires
 * `host:net`. Clock/scheduler/ID ports stay available to all plugins.
 */
export function createCapabilityGatedHostPorts(
  ports: PluginHostPorts,
  assertCap: (capability: PluginCapability, action: string) => void,
): PluginHostPorts {
  return {
    process: gatePort('host:process', 'process', ports.process, assertCap),
    env: gatePort('host:process', 'env', ports.env, assertCap),
    fs: gatePort('host:fs', 'fs', ports.fs, assertCap),
    net: gatePort('host:net', 'net', ports.net, assertCap),
    clock: ports.clock,
    scheduler: ports.scheduler,
    ids: ports.ids,
  };
}
