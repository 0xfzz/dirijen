import type { Block } from '@dirijen/web-sdk';
import { renderFileGlyph } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';
import { Markdown } from './markdown.tsx';

type TextBlock = Extract<Block, { type: 'text' }>;

const FILE_MENTION_RE =
  /(^|[\s([{'"`,])@((?:[A-Za-z0-9._~/-]*\/[A-Za-z0-9._~/-]+|[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}))(?=$|[\s)\]}'",.!?:;])/g;

function fileLeaf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut >= 0 ? path.slice(cut + 1) : path;
}

function renderPlainWithFileMentions(text: string): ReactNode {
  FILE_MENTION_RE.lastIndex = 0;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match = FILE_MENTION_RE.exec(text);
  while (match !== null) {
    const prefix = match[1] ?? '';
    const filePath = match[2] ?? '';
    const atOffset = match.index + prefix.length;
    if (atOffset > cursor) {
      nodes.push(text.slice(cursor, atOffset));
    }
    nodes.push(
      <span
        key={`fm-${atOffset}-${filePath}`}
        data-file-mention={filePath}
        title={filePath}
        className="mx-0.5 inline-flex max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-md border border-border/75 bg-card/90 px-1.5 py-0.5 align-baseline font-mono text-ui-xs font-medium text-foreground"
      >
        {renderFileGlyph({ name: fileLeaf(filePath) }, 12, 'shrink-0 text-muted-foreground')}
        <span className="truncate">@{filePath}</span>
      </span>,
    );
    cursor = atOffset + 1 + filePath.length;
    match = FILE_MENTION_RE.exec(text);
  }
  if (cursor === 0) return text;
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/**
 * Assistant/user prose. User prompts render verbatim (with `@file` mention
 * pills); assistant prose renders safe pure-React Markdown (no HTML parsing, no
 * `dangerouslySetInnerHTML`).
 */
export function TextBlockView({ block, plain = false }: { block: TextBlock; plain?: boolean }) {
  if (plain) {
    return (
      <div
        data-block="text"
        className="min-w-0 max-w-full text-ui-md leading-[1.6] whitespace-pre-wrap touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
      >
        {renderPlainWithFileMentions(block.text)}
      </div>
    );
  }
  return <Markdown text={block.text} />;
}
