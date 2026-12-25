/**
 * Browser wrapper around the optional generic annotation editor toolkit.
 */
import {
  ANNOTATION_CANVAS_CLASS,
  AnnotationEditor,
  type AnnotationEditorProps,
} from '@dirijen/plugin-annotation';
import { PLUGIN_ID } from '../shared.ts';
import type { BrowserAnnotationTarget } from './types.ts';

export type BrowserAnnotationEditorProps = Omit<
  AnnotationEditorProps<BrowserAnnotationTarget, typeof PLUGIN_ID>,
  'surface' | 'header' | 'canvasDataSlot' | 'canvasAriaLabel' | 'canvasClassName'
>;

export function BrowserAnnotationEditor(props: BrowserAnnotationEditorProps) {
  return (
    <AnnotationEditor<BrowserAnnotationTarget, typeof PLUGIN_ID>
      {...props}
      surface={PLUGIN_ID}
      header={(target) => ({
        heading: 'Annotate browser screenshot',
        metaTitle: target.url,
        metaText: `${target.title.trim() !== '' ? `${target.title} · ` : ''}${target.url}`,
      })}
      canvasDataSlot="browser-annotation-canvas"
      canvasAriaLabel="Annotated browser screenshot canvas"
      canvasClassName={ANNOTATION_CANVAS_CLASS}
    />
  );
}
