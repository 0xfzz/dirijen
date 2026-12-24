/**
 * Pure line-selection helpers for `files/use-code-line-selection.ts`.
 *
 * Gutter click/shift-click and drag extend produce `MentionLineRange`s; the
 * selected text and prompt reference follow the same clamping rules.
 */
import {
  buildPromptReference,
  type MentionLineRange,
  mentionRange,
  type PromptReference,
} from '@dirijen/web-sdk';
import { clampMentionSnippet } from './code-preview-perf.ts';

export interface GutterSelectionOutcome {
  readonly range: MentionLineRange | null;
  readonly rangeExtending: boolean;
  readonly dragAnchor: number | null;
}

/** Gutter single-click (sets anchor) or shift/extend-click (extends from start). */
export function gutterClickSelection(
  selectedRange: MentionLineRange | null,
  lineNum: number,
  shiftKey: boolean,
  rangeExtending: boolean,
): GutterSelectionOutcome {
  if ((shiftKey || rangeExtending) && selectedRange !== null) {
    const next = mentionRange(selectedRange.start, lineNum);
    if (next) {
      return { range: next, rangeExtending: false, dragAnchor: null };
    }
  }
  return { range: { start: lineNum, end: lineNum }, rangeExtending, dragAnchor: lineNum };
}

/** Gutter drag extends only while a drag anchor exists and the primary button is held. */
export function gutterDragSelection(
  dragAnchor: number | null,
  lineNum: number,
  buttons: number,
): MentionLineRange | null {
  if (dragAnchor === null || buttons !== 1) return null;
  return mentionRange(dragAnchor, lineNum);
}

/** Selected text lines, or the native selection override when present. */
export function selectedLinesText(
  lines: readonly string[],
  range: MentionLineRange | null,
  override: string | null,
): string {
  if (range === null) return '';
  if (override !== null) return override;
  return lines.slice(range.start - 1, range.end).join('\n');
}

/** Prompt reference for the selected range, clamped to the mention snippet cap. */
export function lineSelectionReference(
  mentionLabel: string,
  range: MentionLineRange | null,
  selectedText: string,
): PromptReference | null {
  if (range === null) return null;
  return buildPromptReference({
    kind: 'selection',
    label: mentionLabel,
    range,
    text: clampMentionSnippet(selectedText),
  });
}
