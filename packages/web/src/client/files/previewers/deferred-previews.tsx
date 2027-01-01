/** The built-in file previews, each fetched when a file of its kind is opened. */
import { deferredView } from '../../lib/deferred.tsx';

export const CodePreview = deferredView(() => import('../code-preview.tsx').then((mod) => mod.CodePreview));
export const CsvPreview = deferredView(() => import('./csv-preview.tsx').then((mod) => mod.CsvPreview));
export const MarkdownPreview = deferredView(() =>
  import('./markdown-preview.tsx').then((mod) => mod.MarkdownPreview),
);
export const MediaPreview = deferredView(() => import('./media-preview.tsx').then((mod) => mod.MediaPreview));
export const UniversalPreview = deferredView(() =>
  import('./universal-preview.tsx').then((mod) => mod.UniversalPreview),
);
export const VisualOrSourcePreview = deferredView(() =>
  import('./visual-source-preview.tsx').then((mod) => mod.VisualOrSourcePreview),
);
