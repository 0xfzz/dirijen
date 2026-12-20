import { errorMessage, normalizeWorkspaceAttachmentPath } from '@dirijen/web-sdk';
import { usePluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useState } from 'react';
import {
  type BrowserAnnotationSnapshot,
  type BrowserAnnotationTarget,
  browserAnnotationFileName,
  buildBrowserAnnotationReference,
} from './annotation/types.ts';
import type { BrowserScreenshotResponse, BrowserStatus } from './shared.ts';

const API_BASE = `/api/plugins/virtual-browser`;

export type BrowserApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export interface BrowserAnnotationState {
  readonly imageSrc: string;
  readonly imageSize: { readonly width: number; readonly height: number };
  readonly target: BrowserAnnotationTarget;
}

export interface UseBrowserAnnotationOptions {
  readonly apiCall: BrowserApiCall;
  readonly statusState: BrowserStatus['state'] | undefined;
  readonly busy: boolean;
}

export function useBrowserAnnotation({ apiCall, statusState, busy }: UseBrowserAnnotationOptions) {
  const sdk = usePluginSdk();
  const toast = useToast();
  const [annotation, setAnnotation] = useState<BrowserAnnotationState | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const openAnnotationEditor = useCallback(async (): Promise<void> => {
    if (statusState !== 'running' || busy || annotationBusy) return;
    setAnnotationError(null);
    try {
      const shot = await apiCall<BrowserScreenshotResponse>('POST', `${API_BASE}/screenshot`, {});
      const target: BrowserAnnotationTarget = {
        surface: 'virtual-browser',
        url: shot.url,
        title: shot.title,
        viewport: { width: shot.width, height: shot.height },
        capturedAt: shot.capturedAt,
      };
      setAnnotation({
        imageSrc: `data:image/png;base64,${shot.pngBase64}`,
        imageSize: { width: shot.width, height: shot.height },
        target,
      });
    } catch (captureError) {
      const message = errorMessage(captureError);
      toast.push(`Could not capture screenshot: ${message}`, 'destructive');
    }
  }, [annotationBusy, apiCall, busy, statusState, toast]);

  const attachAnnotation = useCallback(
    async ({ blob, snapshot }: { blob: Blob; snapshot: BrowserAnnotationSnapshot }): Promise<void> => {
      setAnnotationBusy(true);
      setAnnotationError(null);
      try {
        const uploaded = await sdk.composer.attachArtifact({
          blob,
          fileName: browserAnnotationFileName(snapshot.target),
          mediaType: 'image/png',
          buildReference: (artifact) => {
            const path =
              artifact.workspacePath === undefined
                ? null
                : normalizeWorkspaceAttachmentPath(artifact.workspacePath);
            if (path === null) {
              throw new Error('Server did not return a workspace path for the annotated screenshot.');
            }
            const reference = buildBrowserAnnotationReference(snapshot, {
              id: artifact.id,
              name: artifact.name,
              mediaType: artifact.mediaType,
              size: artifact.size,
              path,
              uri: artifact.uri,
              previewUrl: artifact.previewUrl,
            });
            if (reference === null) {
              throw new Error('Could not build annotation mention context.');
            }
            return reference;
          },
        });
        if (uploaded.status === 'attached') {
          toast.push('Annotated screenshot attached to the composer.', 'success');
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
    annotationBusy,
    annotationError,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
  };
}
