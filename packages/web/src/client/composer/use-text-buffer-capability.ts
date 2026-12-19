import type { TextBufferCapability } from '@dirijen/web-sdk/client';
import { useMemo, useRef } from 'react';

/**
 * What a text buffer surface must provide for the shared capability.
 *
 * The composer and the onboarding composer each hand-rolled the same five methods
 * (read selection, replace, insert at cursor, append, focus). They had already
 * drifted — only one knew that appending a multi-line chunk needs a newline — so
 * the behaviour lives here once and both surfaces bind to it.
 */
export interface TextBufferBinding {
  /** Current text, as the surface holds it. */
  readonly text: string;
  /** The live element, for caret reads and focus (may be null before mount). */
  readonly element: HTMLElement | null;
  /** Optional custom selection reader for rich inline-chip surfaces. */
  readonly getSelection?: (() => { start: number; end: number }) | undefined;
  /** Replace the text and put the caret at `caret`. */
  readonly setText: (text: string, caret: number) => void;
  /** Submit the current text; `onBusy` is the caller's queue/steer preference. */
  readonly submit: (opts?: { readonly onBusy?: 'queue' | 'steer' }) => void;
}

function selectionOf(
  text: string,
  element: HTMLElement | null,
  getSelection?: () => { start: number; end: number },
): { start: number; end: number } {
  if (getSelection !== undefined) return getSelection();
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    const start = element.selectionStart ?? text.length;
    return { start, end: element.selectionEnd ?? start };
  }
  return { start: text.length, end: text.length };
}

/** One `TextBufferCapability` implementation for every composer-shaped surface. */
export function useTextBufferCapability(binding: TextBufferBinding): TextBufferCapability {
  const latestRef = useRef(binding);
  latestRef.current = binding;

  return useMemo<TextBufferCapability>(
    () => ({
      getSnapshot: () => {
        const { text, element, getSelection } = latestRef.current;
        const { start, end } = selectionOf(text, element, getSelection);
        return { text, selectionStart: start, selectionEnd: end };
      },
      replace: (next) => latestRef.current.setText(next, next.length),
      insertAtCursor: (chunk) => {
        const { text, element, getSelection, setText } = latestRef.current;
        const { start, end } = selectionOf(text, element, getSelection);
        setText(`${text.slice(0, start)}${chunk}${text.slice(end)}`, start + chunk.length);
      },
      append: (chunk) => {
        const { text, setText } = latestRef.current;
        // A multi-line chunk needs a newline, not a space: pasting a block prompt
        // after existing text would otherwise merge the first line into it.
        const needsBreak = text.trim() !== '' && !/[\s\n]$/.test(text);
        const separator = needsBreak ? (chunk.includes('\n') ? '\n' : ' ') : '';
        const next = `${text}${separator}${chunk}`;
        setText(next, next.length);
      },
      submit: (opts) => latestRef.current.submit(opts),
      focus: () => latestRef.current.element?.focus(),
    }),
    [],
  );
}
