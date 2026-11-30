import type { Block } from '../../shared/api.ts';
import { Markdown } from './markdown.tsx';

type TextBlock = Extract<Block, { type: 'text' }>;

/**
 * Assistant/user prose. User prompts render verbatim; assistant prose renders
 * safe pure-React Markdown (no HTML parsing, no `dangerouslySetInnerHTML`).
 */
export function TextBlockView({ block, plain = false }: { block: TextBlock; plain?: boolean }) {
  if (plain) {
    return (
      <div
        data-block="text"
        className="text-ui-lg leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
      >
        {block.text}
      </div>
    );
  }
  return <Markdown text={block.text} />;
}
