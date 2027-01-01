/** The built-in `renderDiff` enhancer: parse or compute the lines, then draw them. */
import { languageFromPath } from '@dirijen/web-sdk';
import type { DisplayRenderEnhancers } from '@dirijen/web-sdk/ui';
import { DiffLinesView } from '../transcript/code-highlight.tsx';
import { computeLineDiff, parseUnifiedDiff } from '../transcript/file-change-parser.ts';

export type DiffViewProps = Parameters<NonNullable<DisplayRenderEnhancers['renderDiff']>>[0];

export function HostDiffView({ patch, oldText, newText, path, compact }: DiffViewProps) {
  const lines =
    patch !== undefined
      ? parseUnifiedDiff(patch)
      : oldText !== undefined || newText !== undefined
        ? computeLineDiff(oldText ?? '', newText ?? '')
        : [];
  const language = path !== undefined ? languageFromPath(path) : '';
  return (
    <DiffLinesView lines={lines} language={language} maxHeightClass={compact ? 'max-h-48' : 'max-h-96'} />
  );
}
