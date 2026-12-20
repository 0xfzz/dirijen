/**
 * Android wrapper around the optional generic annotation editor toolkit.
 */
import {
  type AnnotationApplyInput,
  AnnotationEditor,
  type AnnotationEditorProps,
} from '@dirijen/plugin-annotation';
import type { AndroidAnnotationTarget } from './types.ts';

export type AndroidAnnotationApplyInput = AnnotationApplyInput<AndroidAnnotationTarget, 'virtual-android'>;

export type AndroidAnnotationEditorProps = Omit<
  AnnotationEditorProps<AndroidAnnotationTarget, 'virtual-android'>,
  'surface' | 'header' | 'canvasDataSlot' | 'canvasAriaLabel' | 'canvasClassName'
>;

export function AndroidAnnotationEditor(props: AndroidAnnotationEditorProps) {
  return (
    <AnnotationEditor<AndroidAnnotationTarget, 'virtual-android'>
      {...props}
      surface="virtual-android"
      header={(target) => ({
        heading: 'Annotate device screenshot',
        metaTitle: `${target.model} · ${target.serial}`,
        metaText: `${target.model.trim() !== '' ? `${target.model} · ` : ''}${target.serial}${target.androidVersion.trim() !== '' ? ` · Android ${target.androidVersion}` : ''}`,
      })}
      canvasDataSlot="android-annotation-canvas"
      canvasAriaLabel="Annotated device screenshot canvas"
      canvasClassName="virtual-android-annotation-canvas"
    />
  );
}
