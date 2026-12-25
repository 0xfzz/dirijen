/**
 * Generic annotated-screenshot capture -> annotate -> upload -> attach flow.
 * Surface plugins supply only their target shaping, filename, and mention
 * builder; capture/upload/error/toast state stays in this shared hook.
 */
import { errorMessage, normalizeWorkspaceAttachmentPath, type PromptReference } from '@dirijen/web-sdk';
import { usePluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useState } from 'react';
import { usePluginApi } from './plugin-api.ts';
import type { PluginMediaState } from './plugin-runtime.ts';
import type { AnnotationAttachment, AnnotationSize } from './types.ts';

export interface AnnotationScreenshotResponse {
  readonly pngBase64: string;
  readonly width: number;
  readonly height: number;
  readonly capturedAt: number;
}

export interface AnnotatedScreenshotState<TTarget> {
  readonly imageSrc: string;
  readonly imageSize: AnnotationSize;
  readonly target: TTarget;
}

export interface UseAnnotatedScreenshotOptions<
  TTarget,
  TSnapshot extends { readonly target: TTarget },
  TShot extends AnnotationScreenshotResponse = AnnotationScreenshotResponse,
> {
  readonly pluginId: string;
  readonly statusState: PluginMediaState | undefined;
  readonly busy: boolean;
  readonly captureErrorPrefix: string;
  readonly attachedMessage: string;
  readonly queuedMessage?: string | undefined;
  readonly createTarget: (shot: TShot) => TTarget;
  readonly fileName: (target: TTarget) => string;
  readonly buildReference: (snapshot: TSnapshot, attachment: AnnotationAttachment) => PromptReference | null;
}

export interface AnnotatedScreenshotHook<TTarget, TSnapshot> {
  readonly annotation: AnnotatedScreenshotState<TTarget> | null;
  readonly annotationBusy: boolean;
  readonly annotationError: string | null;
  readonly openAnnotationEditor: () => Promise<void>;
  readonly attachAnnotation: (input: { readonly blob: Blob; readonly snapshot: TSnapshot }) => Promise<void>;
  readonly closeAnnotation: () => void;
}

export function useAnnotatedScreenshot<
  TTarget,
  TSnapshot extends { readonly target: TTarget },
  TShot extends AnnotationScreenshotResponse = AnnotationScreenshotResponse,
>(
  options: UseAnnotatedScreenshotOptions<TTarget, TSnapshot, TShot>,
): AnnotatedScreenshotHook<TTarget, TSnapshot> {
  const {
    pluginId,
    statusState,
    busy,
    captureErrorPrefix,
    attachedMessage,
    queuedMessage = 'Annotation queued — open Back to attach it in a conversation.',
    createTarget,
    fileName,
    buildReference,
  } = options;
  const sdk = usePluginSdk();
  const toast = useToast();
  const { apiBase, apiCall } = usePluginApi(pluginId);
  const [annotation, setAnnotation] = useState<AnnotatedScreenshotState<TTarget> | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const openAnnotationEditor = useCallback(async (): Promise<void> => {
    if (statusState !== 'running' || busy || annotationBusy) return;
    setAnnotationError(null);
    try {
      const shot = await apiCall<TShot>('POST', `${apiBase}/screenshot`, {});
      setAnnotation({
        imageSrc: `data:image/png;base64,${shot.pngBase64}`,
        imageSize: { width: shot.width, height: shot.height },
        target: createTarget(shot),
      });
    } catch (captureError) {
      toast.push(`${captureErrorPrefix}: ${errorMessage(captureError)}`, 'destructive');
    }
  }, [annotationBusy, apiBase, apiCall, busy, captureErrorPrefix, createTarget, statusState, toast]);

  const attachAnnotation = useCallback(
    async ({ blob, snapshot }: { readonly blob: Blob; readonly snapshot: TSnapshot }): Promise<void> => {
      setAnnotationBusy(true);
      setAnnotationError(null);
      try {
        const result = await sdk.composer.attachArtifact({
          blob,
          fileName: fileName(snapshot.target),
          mediaType: 'image/png',
          buildReference: (uploaded) => {
            const path =
              uploaded.workspacePath === undefined
                ? null
                : normalizeWorkspaceAttachmentPath(uploaded.workspacePath);
            if (path === null) {
              throw new Error('Server did not return a workspace path for the annotated screenshot.');
            }
            const reference = buildReference(snapshot, {
              id: uploaded.id,
              name: uploaded.name,
              mediaType: uploaded.mediaType,
              size: uploaded.size,
              path,
              uri: uploaded.uri,
              previewUrl: uploaded.previewUrl,
            });
            if (reference === null) {
              throw new Error('Could not build annotation mention context.');
            }
            return reference;
          },
        });
        if (result.status === 'attached') {
          toast.push(attachedMessage, 'success');
        } else {
          toast.push(queuedMessage, 'info');
        }
        setAnnotation(null);
      } catch (attachError) {
        setAnnotationError(errorMessage(attachError));
      } finally {
        setAnnotationBusy(false);
      }
    },
    [attachedMessage, buildReference, fileName, queuedMessage, sdk, toast],
  );

  const closeAnnotation = useCallback((): void => {
    if (annotationBusy) return;
    setAnnotation(null);
    setAnnotationError(null);
  }, [annotationBusy]);

  return {
    annotation,
    annotationBusy,
    annotationError,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
  };
}
