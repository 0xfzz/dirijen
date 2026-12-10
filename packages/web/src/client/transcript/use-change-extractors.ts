import { changeExtractorExtensionPoint, listRegisteredChangeExtractors } from '@dirijen/web-sdk/client';
import { useMemo, useSyncExternalStore } from 'react';
import { ensureDefaultChangeExtractors } from './change-extractors/extractors.ts';
import type {
  ChangeExtractor,
  FileChangeEntry,
  NormalizedToolCallContext,
} from './change-extractors/types.ts';

ensureDefaultChangeExtractors();

/**
 * The extractor pipeline, read reactively.
 *
 * Plugins may register, replace, or remove an extractor at runtime (hot reload,
 * enable/disable); the transcript re-renders because this subscribes to the
 * registry snapshot instead of capturing a module-level array once.
 */
export function useChangeExtractors(): readonly ChangeExtractor[] {
  const version = useSyncExternalStore(
    changeExtractorExtensionPoint.subscribe,
    changeExtractorExtensionPoint.getSnapshot,
    changeExtractorExtensionPoint.getSnapshot,
  );
  return useMemo(() => {
    void version;
    return listRegisteredChangeExtractors<FileChangeEntry, NormalizedToolCallContext>().map((entry) => ({
      id: entry.id,
      extract: (ctx: NormalizedToolCallContext) => [...entry.extract(ctx)],
    }));
  }, [version]);
}
