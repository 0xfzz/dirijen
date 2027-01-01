/**
 * Markdown, highlighting and diffs, fetched when something first draws them.
 * Each falls back to the plain text, so nothing is hidden while loading.
 */
import { deferredView } from '../lib/deferred.tsx';
import type { DiffViewProps } from './diff-view.tsx';

export const MarkdownView = deferredView<{ text: string }>(
  () => import('../transcript/markdown.tsx').then((mod) => mod.Markdown),
  ({ text }) => <div className="whitespace-pre-wrap">{text}</div>,
);

export const CodeLine = deferredView<{ line: string; language: string }>(
  () => import('./highlighted-line.tsx').then((mod) => mod.HighlightedLine),
  ({ line }) => line,
);

export const DiffView = deferredView<DiffViewProps>(() =>
  import('./diff-view.tsx').then((mod) => mod.HostDiffView),
);
