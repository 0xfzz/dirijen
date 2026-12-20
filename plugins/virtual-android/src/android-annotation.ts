import { errorMessage, normalizeWorkspaceAttachmentPath } from '@dirijen/web-sdk';
import { usePluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useState } from 'react';
import {
  type AndroidAnnotationSnapshot,
  type AndroidAnnotationTarget,
  androidAnnotationFileName,
  buildAndroidAnnotationReference,
} from './annotation/types.ts';
import type { AndroidScreenshotResponse, AndroidStatus } from './shared.ts';

const API_BASE = `/api/plugins/virtual-android`;

type AndroidApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export interface AndroidAnnotationState {
  readonly imageSrc: string;
  readonly imageSize: { readonly width: number; readonly height: number };
}

export interface UseAndroidAnnotationOptions {
  readonly apiCall: AndroidApiCall;
  readonly statusState: AndroidStatus['state'] | undefined;
  readonly busy: boolean;
}

export function useAndroidAnnotation({ apiCall, statusState, busy }: UseAndroidAnnotationOptions) {
  const sdk = usePluginSdk();
  const toast = useToast();
  const [annotation, setAnnotation] = useState<{
    readonly imageSrc: string;
    readonly imageSize: { readonly width: number; readonly height: number };
    readonly target: AndroidAnnotationTarget;
  } | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const openAnnotationEditor = useCallback(async (): Promise<void> => {
    if (statusState !== 'running' || busy || annotationBusy) return;
    setAnnotationError(null);
    try {
      const shot = await apiCall<AndroidScreenshotResponse>('POST', `${API_BASE}/screenshot`, {});
      const target: AndroidAnnotationTarget = {
        surface: 'virtual-android',
        serial: shot.serial,
        model: shot.model,
        androidVersion: shot.androidVersion,
        resolution: { width: shot.width, height: shot.height },
        ...(shot.packageName !== undefined && shot.packageName !== ''
          ? { packageName: shot.packageName }
          : {}),
        capturedAt: shot.capturedAt,
      };
      setAnnotation({
        imageSrc: `data:image/png;base64,${shot.pngBase64}`,
        imageSize: { width: shot.width, height: shot.height },
        target,
      });
    } catch (captureError) {
      const message = errorMessage(captureError);
      toast.push(`Could not capture Android screenshot: ${message}`, 'destructive');
    }
  }, [annotationBusy, apiCall, busy, statusState, toast]);

  const attachAnnotation = useCallback(
    async ({ blob, snapshot }: { blob: Blob; snapshot: AndroidAnnotationSnapshot }): Promise<void> => {
      setAnnotationBusy(true);
      setAnnotationError(null);
      try {
        const result = await sdk.composer.attachArtifact({
          blob,
          fileName: androidAnnotationFileName(snapshot.target),
          mediaType: 'image/png',
          buildReference: (uploaded) => {
            const path =
              uploaded.workspacePath === undefined
                ? null
                : normalizeWorkspaceAttachmentPath(uploaded.workspacePath);
            if (path === null) {
              throw new Error('Server did not return a workspace path for the annotated screenshot.');
            }
            const reference = buildAndroidAnnotationReference(snapshot, {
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
          toast.push('Annotated Android screenshot attached to the composer.', 'success');
        } else {
          toast.push('Annotation queued — open Back to attach it in a conversation.', 'info');
        }
        setAnnotation(null);
      } catch (attachError) {
        setAnnotationError(errorMessage(attachError));
      } finally {
        setAnnotationBusy(false);
      }
    },
    [sdk, toast],
  );

  const closeAnnotation = useCallback((): void => {
    if (annotationBusy) return;
    setAnnotation(null);
    setAnnotationError(null);
  }, [annotationBusy]);

  return {
    annotation,
    setAnnotation,
    annotationBusy,
    annotationError,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
    clearAnnotationError: useCallback(() => setAnnotationError(null), []),
  };
}
