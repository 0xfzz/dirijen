import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import { contributeThreadEventFolder, type ThreadEventFolderRegistration } from './thread-events-core.ts';

export * from './thread-events-core.ts';

export const threadEventFolderExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.threadEventFolder,
);

export function subscribeThreadEventFolders(listener: () => void): () => void {
  return threadEventFolderExtensionPoint.subscribe(listener);
}

export function getThreadEventFoldersSnapshot(): number {
  return threadEventFolderExtensionPoint.getSnapshot();
}

export function registerThreadEventFolder<TState>(
  registration: ThreadEventFolderRegistration<TState>,
): () => void {
  return contributeThreadEventFolder(threadEventFolderExtensionPoint, registration);
}

export function getThreadEventFolders(): readonly ThreadEventFolderRegistration[] {
  return threadEventFolderExtensionPoint.resolved().map((entry) => entry.spec);
}
