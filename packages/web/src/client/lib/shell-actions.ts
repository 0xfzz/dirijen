/**
 * React bridge to the shell's narrow action port (open panels, select sessions,
 * open settings, focus composer, insert mentions).
 */

import {
  resolveScopedCapability,
  type ShellActionCapability,
  ShellActionCapabilityToken,
} from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useSyncExternalStore } from 'react';

export function useShellActions(): ShellActionCapability | undefined {
  const runtime = useClientRuntime();
  useSyncExternalStore(runtime.scopes.subscribe, runtime.scopes.getSnapshot, runtime.scopes.getSnapshot);
  return (
    runtime.scopes.resolve(ShellActionCapabilityToken, {}) ??
    runtime.scopes.resolve(ShellActionCapabilityToken)
  );
}

export function resolveShellActions(): ShellActionCapability | undefined {
  return (
    resolveScopedCapability(ShellActionCapabilityToken, {}) ??
    resolveScopedCapability(ShellActionCapabilityToken)
  );
}
