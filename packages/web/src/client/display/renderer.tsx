/**
 * Host DisplayRenderer adapter: exports the built-in enhancer bundle for the
 * host client runtime to install, plus the SDK renderer components.
 */
import { languageFromPath } from '@dirijen/web-sdk';
import type { DisplayRenderEnhancers } from '@dirijen/web-sdk/ui';
import { DiffLinesView, tokenizeCodeLine } from '../transcript/code-highlight.tsx';
import { computeLineDiff, parseUnifiedDiff } from '../transcript/file-change-parser.ts';
import { Markdown } from '../transcript/markdown.tsx';

export const hostDisplayRenderEnhancers: DisplayRenderEnhancers = {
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
};

export {
  DisplayNodeView,
  DisplayRenderer,
  PluginErrorBoundary,
  PluginRecoveryCard,
} from '@dirijen/web-sdk/ui';
