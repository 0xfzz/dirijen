/**
 * Android wrapper around the optional generic annotation editor toolkit.
 */
import {
  ANNOTATION_CANVAS_CLASS,
  AnnotationEditor,
  type AnnotationEditorProps,
} from '@dirijen/plugin-annotation';
import { PLUGIN_ID } from '../shared.ts';
import type { AndroidAnnotationTarget } from './types.ts';

export type AndroidAnnotationEditorProps = Omit<
  AnnotationEditorProps<AndroidAnnotationTarget, typeof PLUGIN_ID>,
  'surface' | 'header' | 'canvasDataSlot' | 'canvasAriaLabel' | 'canvasClassName'
>;

export function AndroidAnnotationEditor(props: AndroidAnnotationEditorProps) {
  return (
    <AnnotationEditor<AndroidAnnotationTarget, typeof PLUGIN_ID>
      {...props}
      surface={PLUGIN_ID}
      header={(target) => ({
        heading: 'Annotate device screenshot',
        metaTitle: `${target.model} · ${target.serial}`,
        metaText: `${target.model.trim() !== '' ? `${target.model} · ` : ''}${target.serial}${target.androidVersion.trim() !== '' ? ` · Android ${target.androidVersion}` : ''}`,
      })}
      canvasDataSlot="android-annotation-canvas"
      canvasAriaLabel="Annotated device screenshot canvas"
      canvasClassName={ANNOTATION_CANVAS_CLASS}
    />
  );
}
