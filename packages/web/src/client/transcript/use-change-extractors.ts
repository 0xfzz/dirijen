import { changeExtractorExtensionPoint } from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';

/**
 * Re-renders the caller when a plugin adds, replaces, or removes a change
 * extractor, and returns a value that changes with it for memo dependencies.
 */
export function useChangeExtractorVersion(): number {
  return useSyncExternalStore(
    changeExtractorExtensionPoint.subscribe,
    changeExtractorExtensionPoint.getSnapshot,
    changeExtractorExtensionPoint.getSnapshot,
  );
}
