/**
 * The conversation views, fetched when first shown: the shell (sidebar and
 * header) works without the composer, transcript and start screen.
 */
import { MarkdownView } from '../display/deferred-renderers.tsx';
import { BuiltinBlock } from '../transcript/deferred-block.tsx';
import { deferredView } from './deferred.tsx';

export const ChatBody = deferredView(
  // The transcript draws blocks and Markdown at once, so they arrive together.
  () =>
    Promise.all([
      import('../thread/thread-pane-body.tsx'),
      BuiltinBlock.preload(),
      MarkdownView.preload(),
    ]).then(([mod]) => mod.ThreadPaneBody),
  () => <div className="min-h-0 flex-1" aria-busy="true" />,
);

export const ChatStart = deferredView(
  () => import('../thread/thread-pane-empty.tsx').then((mod) => mod.ThreadPaneEmpty),
  () => <main id="main-content" tabIndex={-1} aria-busy="true" className="h-full bg-background" />,
);

export const PaneGrid = deferredView(() =>
  import('../thread/pane-grid.tsx').then((mod) => mod.PaneResizableGrid),
);
