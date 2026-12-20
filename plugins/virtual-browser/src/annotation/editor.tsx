/**
 * Browser wrapper around the optional generic annotation editor toolkit.
 */
import {
  type AnnotationApplyInput,
  AnnotationEditor,
  type AnnotationEditorProps,
} from '@dirijen/plugin-annotation';
import type { BrowserAnnotationTarget } from './types.ts';

export type BrowserAnnotationApplyInput = AnnotationApplyInput<BrowserAnnotationTarget, 'virtual-browser'>;

export type BrowserAnnotationEditorProps = Omit<
  AnnotationEditorProps<BrowserAnnotationTarget, 'virtual-browser'>,
  'surface' | 'header' | 'canvasDataSlot' | 'canvasAriaLabel' | 'canvasClassName'
>;

export function BrowserAnnotationEditor(props: BrowserAnnotationEditorProps) {
  return (
    <AnnotationEditor<BrowserAnnotationTarget, 'virtual-browser'>
      {...props}
      surface="virtual-browser"
      header={(target) => ({
        heading: 'Annotate browser screenshot',
        metaTitle: target.url,
        metaText: `${target.title.trim() !== '' ? `${target.title} · ` : ''}${target.url}`,
      })}
      canvasDataSlot="browser-annotation-canvas"
      canvasAriaLabel="Annotated browser screenshot canvas"
      canvasClassName="virtual-browser-annotation-canvas"
    />
  );
}
