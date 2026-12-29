/**
 * Capability gate around the coordination drive surface (no Node/Bun imports).
 *
 * Every call needs `coordination:drive`, checked when the call is made rather
 * than when the facade is built, so a capability revoked at runtime takes effect
 * immediately.
 */
import type { PluginCapability } from '@dirijen/web-sdk';
import type { PluginCoordinationDrive } from '@dirijen/web-sdk/server';

export function gateCoordinationDrive(
  drive: PluginCoordinationDrive,
  assertCap: (capability: PluginCapability, action: string) => void,
): PluginCoordinationDrive {
  const gated = (name: keyof PluginCoordinationDrive) => {
    return async (...args: unknown[]): Promise<unknown> => {
      assertCap('coordination:drive', `call coordination.${name}`);
      const method = drive[name] as (...callArgs: unknown[]) => Promise<unknown>;
      return method.apply(drive, args);
    };
  };
  return {
    openRun: gated('openRun'),
    closeRun: gated('closeRun'),
    spawn: gated('spawn'),
    send: gated('send'),
    ask: gated('ask'),
    receive: gated('receive'),
    join: gated('join'),
    getState: gated('getState'),
    putState: gated('putState'),
  } as PluginCoordinationDrive;
}
