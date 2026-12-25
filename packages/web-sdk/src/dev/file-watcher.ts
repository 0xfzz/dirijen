import { existsSync, watch } from '@dirijen/platform/fs';
import type { FileWatcherPort } from './ports.ts';

/** Default recursive filesystem watcher for plugin dev mode. */
export function createPlatformFileWatcher(): FileWatcherPort {
  return {
    watch(directory, onChange) {
      if (!existsSync(directory)) return null;
      const watcher = watch(directory, { recursive: true }, () => onChange());
      return {
        close() {
          watcher.close();
        },
      };
    },
  };
}
