import {
  type AnnotatedScreenshotHook,
  type AnnotationAttachment,
  useAnnotatedScreenshot,
} from '@dirijen/plugin-annotation';
import type { AndroidAnnotationSnapshot, AndroidAnnotationTarget } from './annotation/types.ts';
import { androidAnnotationFileName, buildAndroidAnnotationReference } from './annotation/types.ts';
import { type AndroidScreenshotResponse, type AndroidStatus, PLUGIN_ID } from './shared.ts';

interface UseAndroidAnnotationOptions {
  readonly statusState: AndroidStatus['state'] | undefined;
  readonly busy: boolean;
  readonly mode?: 'panel' | 'page' | undefined;
}

function androidAnnotationTarget(shot: AndroidScreenshotResponse): AndroidAnnotationTarget {
  return {
    surface: PLUGIN_ID,
    serial: shot.serial,
    model: shot.model,
    androidVersion: shot.androidVersion,
    resolution: { width: shot.width, height: shot.height },
    ...(shot.packageName !== undefined && shot.packageName !== '' ? { packageName: shot.packageName } : {}),
    capturedAt: shot.capturedAt,
  };
}

function androidReference(snapshot: AndroidAnnotationSnapshot, attachment: AnnotationAttachment) {
  return buildAndroidAnnotationReference(snapshot, attachment);
}

function androidAnnotationDetail(target: AndroidAnnotationTarget): string {
  const model = target.model.trim();
  const version = target.androidVersion.trim();
  return [model || target.serial, version !== '' ? `Android ${version}` : ''].filter(Boolean).join(' · ');
}

export function useAndroidAnnotation({
  statusState,
  busy,
  mode = 'panel',
}: UseAndroidAnnotationOptions): AnnotatedScreenshotHook<AndroidAnnotationTarget, AndroidAnnotationSnapshot> {
  return useAnnotatedScreenshot({
    pluginId: PLUGIN_ID,
    mode,
    surfaceLabel: 'Android annotation',
    describeDetail: androidAnnotationDetail,
    statusState,
    busy,
    captureErrorPrefix: 'Could not capture Android screenshot',
    attachedMessage: 'Annotated Android screenshot attached to the composer.',
    createTarget: androidAnnotationTarget,
    fileName: androidAnnotationFileName,
    buildReference: androidReference,
  });
}
