/**
 * Serializable pending-artifact descriptors for annotation plugins.
 *
 * JavaScript closures (`buildReference`) cannot be saved in `IndexedDB`.
 * Plugins encode their pure JSON `AnnotationSnapshot` as a descriptor on
 * enqueue and register a resolver on activation so queued annotations survive
 * full browser refreshes (`Ctrl+Shift+R`).
 */
import { isRecord, normalizeWorkspaceAttachmentPath, type PromptReference } from '@dirijen/web-sdk';
import type { ClientPluginSdk, ComposerArtifactDescriptor } from '@dirijen/web-sdk/client';
import type { AnnotationAttachment, AnnotationSnapshot } from './types.ts';

/** Encode an annotation snapshot into a JSON-safe pending-artifact descriptor. */
export function encodePendingAnnotationDescriptor<TTarget, TSurface extends string>(
  kind: string,
  snapshot: AnnotationSnapshot<TTarget, TSurface>,
): ComposerArtifactDescriptor {
  return {
    kind,
    data: {
      snapshot: {
        surface: snapshot.surface,
        target: snapshot.target,
        image: { width: snapshot.image.width, height: snapshot.image.height },
        marks: [...snapshot.marks],
        ...(snapshot.generalNote !== undefined ? { generalNote: snapshot.generalNote } : {}),
      },
    },
  };
}

/** Validate and unpack an `AnnotationSnapshot` from a persisted descriptor. */
export function decodePendingAnnotationSnapshot<TTarget, TSurface extends string>(
  descriptor: ComposerArtifactDescriptor,
  expectedKind: string,
): AnnotationSnapshot<TTarget, TSurface> | null {
  if (descriptor.kind !== expectedKind) return null;
  const rawSnapshot = descriptor.data['snapshot'];
  if (!isRecord(rawSnapshot)) return null;
  const surface = rawSnapshot['surface'];
  const target = rawSnapshot['target'];
  const image = rawSnapshot['image'];
  const marks = rawSnapshot['marks'];
  if (typeof surface !== 'string' || surface.trim() === '') return null;
  if (!isRecord(target)) return null;
  if (!isRecord(image)) return null;
  const width = image['width'];
  const height = image['height'];
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) return null;
  if (!Array.isArray(marks)) return null;
  const generalNote = rawSnapshot['generalNote'];
  return {
    surface: surface as TSurface,
    target: target as TTarget,
    image: { width, height },
    marks: marks as AnnotationSnapshot<TTarget, TSurface>['marks'],
    ...(typeof generalNote === 'string' && generalNote !== '' ? { generalNote } : {}),
  };
}

const noopDisposer = (): void => {
  // Intentional no-op when the host SDK does not support descriptor resolvers.
};

/** Register a plugin's pending-annotation descriptor resolver on activation. */
export function registerPendingAnnotationResolver<TTarget, TSurface extends string>(
  sdk: ClientPluginSdk,
  kind: string,
  buildReference: (
    snapshot: AnnotationSnapshot<TTarget, TSurface>,
    attachment: AnnotationAttachment,
  ) => PromptReference | null,
): () => void {
  const register = sdk.composer.registerArtifactResolver;
  if (register === undefined) return noopDisposer;
  return register(kind, (descriptor, uploaded) => {
    const snapshot = decodePendingAnnotationSnapshot<TTarget, TSurface>(descriptor, kind);
    if (snapshot === null) return null;
    const path =
      uploaded.workspacePath === undefined ? null : normalizeWorkspaceAttachmentPath(uploaded.workspacePath);
    if (path === null) {
      throw new Error('Server did not return a workspace path for the annotated screenshot.');
    }
    return buildReference(snapshot, {
      id: uploaded.id,
      name: uploaded.name,
      mediaType: uploaded.mediaType,
      size: uploaded.size,
      path,
      uri: uploaded.uri,
      previewUrl: uploaded.previewUrl,
    });
  });
}

/** Human-readable label for a queued annotation in the Pending bar. */
export function formatPendingAnnotationLabel(
  surfaceLabel: string,
  markCount: number,
  hasGeneralNote: boolean,
): string {
  if (markCount > 0) {
    return `${surfaceLabel} (${markCount} ${markCount === 1 ? 'note' : 'notes'})`;
  }
  if (hasGeneralNote) return `${surfaceLabel} (1 note)`;
  return surfaceLabel;
}
