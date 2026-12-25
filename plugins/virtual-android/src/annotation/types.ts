/**
 * Android-specific annotation target metadata and prompt serialization.
 * Generic geometry, editor, and serializer behavior live in the optional
 * `@dirijen/plugin-annotation` toolkit; the web SDK stays annotation-agnostic.
 */
import {
  type AnnotationAttachment,
  type AnnotationMark,
  type AnnotationSnapshot,
  type AnnotationSurfaceAdapter,
  annotationFileStamp,
  buildAnnotationMention,
  describeAnnotationMark,
  renderAnnotationContext,
  safeAnnotationFilePart,
} from '@dirijen/plugin-annotation';
import type { PLUGIN_ID } from '../shared.ts';

export interface AndroidAnnotationTarget {
  readonly surface: typeof PLUGIN_ID;
  readonly serial: string;
  readonly model: string;
  readonly androidVersion: string;
  readonly resolution: { readonly width: number; readonly height: number };
  readonly packageName?: string | undefined;
  readonly capturedAt: number;
}

export type AndroidAnnotationSnapshot = AnnotationSnapshot<AndroidAnnotationTarget, typeof PLUGIN_ID>;
export type AndroidAnnotationAttachment = AnnotationAttachment;

export function describeAndroidAnnotationMark(mark: AnnotationMark): string {
  return describeAnnotationMark(mark);
}

export function androidAnnotationFileName(target: AndroidAnnotationTarget): string {
  const safe = (value: string): string => safeAnnotationFilePart(value, 'device', 48);
  return `android-annotation-${safe(target.serial)}-${safe(target.model)}-${annotationFileStamp(target.capturedAt)}.png`;
}

const ANDROID_ANNOTATION_SURFACE: AnnotationSurfaceAdapter<AndroidAnnotationTarget> = {
  label: 'Android',
  capturedAt: (target) => target.capturedAt,
  promptAttributes: (target) => ({
    serial: target.serial,
    model: target.model,
    android: target.androidVersion,
    resolution: `${Math.round(target.resolution.width)}x${Math.round(target.resolution.height)}`,
    ...(target.packageName !== undefined && target.packageName.trim() !== ''
      ? { 'package-name': target.packageName.trim() }
      : {}),
  }),
};

/** Render the `<dirijen_annotation>` block from a host-uploaded attachment. */
export function renderAndroidAnnotationContext(
  snapshot: AndroidAnnotationSnapshot,
  attachment: AndroidAnnotationAttachment,
): string {
  return renderAnnotationContext(snapshot, attachment, ANDROID_ANNOTATION_SURFACE);
}

/** Display-first annotation mention used by the composer reference tray and transcript. */
export function buildAndroidAnnotationReference(
  snapshot: AndroidAnnotationSnapshot,
  attachment: AndroidAnnotationAttachment,
): ReturnType<typeof buildAnnotationMention> {
  const model = snapshot.target.model.trim();
  const serial = snapshot.target.serial.trim();
  const label = model !== '' ? model : serial !== '' ? serial : 'Android screenshot';
  const version = snapshot.target.androidVersion.trim();
  const detail = [serial, version !== '' ? `Android ${version}` : ''].filter(Boolean).join(' · ');
  return buildAnnotationMention(snapshot, attachment, {
    label,
    name: label,
    detail: detail || label,
    target: label,
    serialized: renderAndroidAnnotationContext(snapshot, attachment),
  });
}
