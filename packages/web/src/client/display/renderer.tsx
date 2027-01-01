/**
 * Host DisplayRenderer adapter: exports the built-in enhancer bundle for the
 * host client runtime to install, plus the SDK renderer components.
 */
import type { DisplayRenderEnhancers } from '@dirijen/web-sdk/ui';
import { CodeLine, DiffView, MarkdownView } from './deferred-renderers.tsx';

export const hostDisplayRenderEnhancers: DisplayRenderEnhancers = {
  renderMarkdown: (content) => <MarkdownView text={content} />,
  renderCodeLine: (line, language) => <CodeLine line={line} language={language} />,
  renderDiff: (props) => <DiffView {...props} />,
};

export {
  DisplayNodeView,
  DisplayRenderer,
  PluginErrorBoundary,
  PluginRecoveryCard,
} from '@dirijen/web-sdk/ui';
