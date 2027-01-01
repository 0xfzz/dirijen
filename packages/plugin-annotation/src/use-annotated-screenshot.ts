/**
 * Generic annotated-screenshot capture -> annotate -> upload -> attach flow.
 * Surface plugins supply only their target shaping, filename, and mention
 * builder; capture/upload/error/toast state and full-page destination picking
 * stay in this shared hook.
 */
import {
  errorMessage,
  normalizeWorkspaceAttachmentPath,
  type PromptReference,
  type Session,
} from '@dirijen/web-sdk';
import { openOverlayPage, ShellActionCapabilityToken } from '@dirijen/web-sdk/client';
import { usePluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AnnotationAttachDestination, AnnotationAttachTargetsConfig } from './editor-helpers.ts';
import { encodePendingAnnotationDescriptor, formatPendingAnnotationLabel } from './pending-descriptor.ts';
import { usePluginApi } from './plugin-api.ts';
import type { PluginMediaState } from './plugin-runtime.ts';
import type { AnnotationAttachment, AnnotationMark, AnnotationSize } from './types.ts';

const MAX_RECENT_DESTINATIONS = 6;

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
  TSnapshot extends {
    readonly surface: string;
    readonly target: TTarget;
    readonly image: AnnotationSize;
    readonly marks: readonly AnnotationMark[];
    readonly generalNote?: string | undefined;
  },
  TShot extends AnnotationScreenshotResponse = AnnotationScreenshotResponse,
> {
  readonly pluginId: string;
  /** `'page'` enables explicit destination picking & durable Pending queue semantics. */
  readonly mode?: 'panel' | 'page' | undefined;
  readonly surfaceLabel?: string | undefined;
  readonly describeDetail?: ((target: TTarget) => string | undefined) | undefined;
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
  readonly attachTargets?: AnnotationAttachTargetsConfig | undefined;
  readonly openAnnotationEditor: () => Promise<void>;
  readonly attachAnnotation: (input: { readonly blob: Blob; readonly snapshot: TSnapshot }) => Promise<void>;
  readonly closeAnnotation: () => void;
}

function sessionDisplayLabel(session: Session): string {
  const title = session.title?.trim();
  if (title !== undefined && title !== '') return title;
  const parts = session.cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? session.id.slice(0, 8);
}

function destinationSessionsOf(
  sessions: readonly Session[],
  focusedSessionId: string | undefined,
): Extract<AnnotationAttachDestination, { kind: 'session' }>[] {
  const active = sessions
    .filter((session) => !session.archived)
    .slice()
    .sort((a, b) => {
      if (a.id === focusedSessionId) return -1;
      if (b.id === focusedSessionId) return 1;
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, MAX_RECENT_DESTINATIONS);
  return active.map((session) => ({
    kind: 'session' as const,
    sessionId: session.id,
    label: sessionDisplayLabel(session),
  }));
}

function useAttachDestinations(sdk: ReturnType<typeof usePluginSdk>, mode: 'panel' | 'page', open: boolean) {
  const [pickedDestination, setPickedDestination] = useState<AnnotationAttachDestination | null>(null);
  const [fetchedSessions, setFetchedSessions] = useState<readonly Session[]>([]);
  const pickedRef = useRef<AnnotationAttachDestination | null>(null);
  const hostState = useSyncExternalStore(sdk.store.subscribe, sdk.store.getState, sdk.store.getState);
  useEffect(() => {
    if (mode !== 'page' || !open || hostState.sessions.length > 0) return;
    const listSessions = sdk.client?.sessions.sessions;
    if (listSessions === undefined) return;
    let active = true;
    void listSessions({ archived: false })
      .then((res) => {
        if (active) setFetchedSessions(Array.isArray(res) ? res : []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [hostState.sessions.length, mode, open, sdk.client]);
  const liveSessions = hostState.sessions.length > 0 ? hostState.sessions : fetchedSessions;
  const sessionDestinations = useMemo(
    () => (mode === 'page' ? destinationSessionsOf(liveSessions, hostState.focus.sessionId) : []),
    [hostState.focus.sessionId, liveSessions, mode],
  );
  const selectedDestination = useMemo<AnnotationAttachDestination>(() => {
    if (pickedDestination !== null) {
      if (pickedDestination.kind !== 'session') return pickedDestination;
      const stillLive = sessionDestinations.find((item) => item.sessionId === pickedDestination.sessionId);
      if (stillLive !== undefined) return stillLive;
    }
    const focused =
      hostState.focus.sessionId !== undefined
        ? sessionDestinations.find((item) => item.sessionId === hostState.focus.sessionId)
        : undefined;
    return focused ?? sessionDestinations[0] ?? { kind: 'later' };
  }, [hostState.focus.sessionId, pickedDestination, sessionDestinations]);
  const handleSelectDestination = useCallback((next: AnnotationAttachDestination): void => {
    pickedRef.current = next;
    setPickedDestination(next);
  }, []);
  const attachTargets = useMemo<AnnotationAttachTargetsConfig | undefined>(
    () =>
      mode === 'page'
        ? { sessions: sessionDestinations, selected: selectedDestination, onSelect: handleSelectDestination }
        : undefined,
    [handleSelectDestination, mode, selectedDestination, sessionDestinations],
  );
  const getEffectiveDestination = useCallback(
    (): AnnotationAttachDestination => pickedRef.current ?? selectedDestination,
    [selectedDestination],
  );
  return { attachTargets, getEffectiveDestination };
}

export function useAnnotatedScreenshot<
  TTarget,
  TSnapshot extends {
    readonly surface: string;
    readonly target: TTarget;
    readonly image: AnnotationSize;
    readonly marks: readonly AnnotationMark[];
    readonly generalNote?: string | undefined;
  },
  TShot extends AnnotationScreenshotResponse = AnnotationScreenshotResponse,
>(
  options: UseAnnotatedScreenshotOptions<TTarget, TSnapshot, TShot>,
): AnnotatedScreenshotHook<TTarget, TSnapshot> {
  const {
    pluginId,
    mode = 'panel',
    surfaceLabel = 'Annotation',
    describeDetail,
    statusState,
    busy,
    captureErrorPrefix,
    attachedMessage,
    queuedMessage = 'Annotation saved in Pending annotations.',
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
  const { attachTargets, getEffectiveDestination } = useAttachDestinations(sdk, mode, annotation !== null);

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

  const notifyQueued = useCallback(
    (destination: AnnotationAttachDestination, label: string): void => {
      if (destination.kind === 'session') {
        const shellActions = sdk.scopes.resolve(ShellActionCapabilityToken);
        toast.push(`Saved "${label}" for "${destination.label}".`, 'info', {
          label: 'Open chat',
          onClick: () => {
            if (shellActions !== undefined) {
              shellActions.openSessions([destination.sessionId]);
            } else {
              openOverlayPage(`/session/${encodeURIComponent(destination.sessionId)}`);
            }
          },
        });
        return;
      }
      if (destination.kind === 'new-chat') {
        toast.push(`Saved "${label}" for New chat.`, 'info', {
          label: 'Open New chat',
          onClick: () => openOverlayPage('/'),
        });
        return;
      }
      toast.push(queuedMessage, 'info');
    },
    [queuedMessage, sdk, toast],
  );

  const attachAnnotation = useCallback(
    async ({ blob, snapshot }: { readonly blob: Blob; readonly snapshot: TSnapshot }): Promise<void> => {
      setAnnotationBusy(true);
      setAnnotationError(null);
      const effectiveDestination = getEffectiveDestination();
      const label = formatPendingAnnotationLabel(
        surfaceLabel,
        snapshot.marks.length,
        Boolean(snapshot.generalNote?.trim()),
      );
      const detail = describeDetail?.(snapshot.target);
      try {
        const result = await sdk.composer.attachArtifact({
          blob,
          fileName: fileName(snapshot.target),
          mediaType: 'image/png',
          label,
          ...(detail !== undefined ? { detail } : {}),
          descriptor: encodePendingAnnotationDescriptor(pluginId, snapshot),
          ...(mode === 'page'
            ? {
                queueOnly: true,
                ...(effectiveDestination.kind === 'session'
                  ? { targetSessionId: effectiveDestination.sessionId }
                  : {}),
              }
            : {}),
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
          notifyQueued(effectiveDestination, label);
        }
        setAnnotation(null);
      } catch (attachError) {
        setAnnotationError(errorMessage(attachError));
      } finally {
        setAnnotationBusy(false);
      }
    },
    [
      attachedMessage,
      buildReference,
      describeDetail,
      fileName,
      getEffectiveDestination,
      mode,
      notifyQueued,
      pluginId,
      sdk,
      surfaceLabel,
      toast,
    ],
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
    attachTargets,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
  };
}
