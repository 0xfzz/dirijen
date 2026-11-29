import type { Block } from '../../shared/api.ts';

type TextBlock = Extract<Block, { type: 'text' }>;

/** Assistant/user prose. Whitespace is preserved and the string is a text node. */
export function TextBlockView({ block }: { block: TextBlock }) {
  return (
    <div
      data-block="text"
      className="text-ui-xl leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
    >
      {block.text}
    </div>
  );
}
