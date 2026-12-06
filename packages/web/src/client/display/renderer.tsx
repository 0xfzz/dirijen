/**
 * Host DisplayRenderer adapter: wires @dirijen/web's syntax highlighting, unified
 * diff, and Markdown components into @dirijen/web-sdk/ui's canonical DisplayRenderer.
 */
import { languageFromPath } from '@dirijen/web-sdk';
import {
  DisplayNodeView,
  DisplayRenderer,
  PluginErrorBoundary,
  PluginRecoveryCard,
  setDisplayRenderEnhancers,
} from '@dirijen/web-sdk/ui';
import { DiffLinesView, tokenizeCodeLine } from '../transcript/code-highlight.tsx';
import { computeLineDiff, parseUnifiedDiff } from '../transcript/file-change-parser.ts';
import { Markdown } from '../transcript/markdown.tsx';

setDisplayRenderEnhancers({
  renderMarkdown: (content) => <Markdown text={content} />,
  renderCodeLine: tokenizeCodeLine,
  renderDiff: ({ patch, oldText, newText, path, compact }) => {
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
  },
});

export { DisplayNodeView, DisplayRenderer, PluginErrorBoundary, PluginRecoveryCard };
