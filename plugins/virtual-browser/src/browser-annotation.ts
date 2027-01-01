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
  readonly mode?: 'panel' | 'page' | undefined;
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

function browserAnnotationDetail(target: BrowserAnnotationTarget): string {
  const title = target.title.trim();
  if (title !== '') return title;
  try {
    return new URL(target.url).hostname || target.url;
  } catch {
    return target.url;
  }
}

export function useBrowserAnnotation({
  statusState,
  busy,
  mode = 'panel',
}: UseBrowserAnnotationOptions): AnnotatedScreenshotHook<BrowserAnnotationTarget, BrowserAnnotationSnapshot> {
  return useAnnotatedScreenshot({
    pluginId: PLUGIN_ID,
    mode,
    surfaceLabel: 'Browser annotation',
    describeDetail: browserAnnotationDetail,
    statusState,
    busy,
    captureErrorPrefix: 'Could not capture screenshot',
    attachedMessage: 'Annotated screenshot attached to the composer.',
    createTarget: browserAnnotationTarget,
    fileName: browserAnnotationFileName,
    buildReference: browserReference,
  });
}
