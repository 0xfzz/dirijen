import {
  type AnnotatedScreenshotHook,
  type AnnotationAttachment,
  useAnnotatedScreenshot,
} from '@dirijen/plugin-annotation';
import type { BrowserAnnotationSnapshot, BrowserAnnotationTarget } from './annotation/types.ts';
import { browserAnnotationFileName, buildBrowserAnnotationReference } from './annotation/types.ts';
import { type BrowserScreenshotResponse, type BrowserStatus, PLUGIN_ID } from './shared.ts';

interface UseBrowserAnnotationOptions {
  readonly statusState: BrowserStatus['state'] | undefined;
  readonly busy: boolean;
}

function browserAnnotationTarget(shot: BrowserScreenshotResponse): BrowserAnnotationTarget {
  return {
    surface: PLUGIN_ID,
    url: shot.url,
    title: shot.title,
    viewport: { width: shot.width, height: shot.height },
    capturedAt: shot.capturedAt,
  };
}

function browserReference(snapshot: BrowserAnnotationSnapshot, attachment: AnnotationAttachment) {
  return buildBrowserAnnotationReference(snapshot, attachment);
}

export function useBrowserAnnotation({
  statusState,
  busy,
}: UseBrowserAnnotationOptions): AnnotatedScreenshotHook<BrowserAnnotationTarget, BrowserAnnotationSnapshot> {
  return useAnnotatedScreenshot({
    pluginId: PLUGIN_ID,
    statusState,
    busy,
    captureErrorPrefix: 'Could not capture screenshot',
    attachedMessage: 'Annotated screenshot attached to the composer.',
    createTarget: browserAnnotationTarget,
    fileName: browserAnnotationFileName,
    buildReference: browserReference,
  });
}
