/**
 * React bridge to the shell's narrow action port (open panels, select sessions,
 * open settings, focus composer, insert mentions).
 */

import {
  getScopeRuntimeSnapshot,
  resolveScopedCapability,
  type ShellActionCapability,
  ShellActionCapabilityToken,
  subscribeScopeRuntime,
} from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';

export function useShellActions(): ShellActionCapability | undefined {
  useSyncExternalStore(subscribeScopeRuntime, getScopeRuntimeSnapshot, getScopeRuntimeSnapshot);
  return (
    resolveScopedCapability(ShellActionCapabilityToken, {}) ??
    resolveScopedCapability(ShellActionCapabilityToken)
  );
}

export function resolveShellActions(): ShellActionCapability | undefined {
  return (
    resolveScopedCapability(ShellActionCapabilityToken, {}) ??
    resolveScopedCapability(ShellActionCapabilityToken)
  );
}
