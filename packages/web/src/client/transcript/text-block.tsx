import type { Block } from '@dirijen/web-sdk';
import { withDeadline } from '@dirijen/web-sdk/client';
import { Button, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { ChatCircle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  findSessionMentionTokens,
  parseSessionSearchHits,
  type SessionMentionToken,
} from '../composer/completion-logic.ts';
import { navigate } from '../router/use-route.ts';
import { Markdown } from './markdown.tsx';

type TextBlock = Extract<Block, { type: 'text' }>;

const FILE_MENTION_RE =
  /(^|[\s([{'"`,])@((?:[A-Za-z0-9._~/-]*\/[A-Za-z0-9._~/-]+|[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}))(?=$|[\s)\]}'",.!?:;])/g;

function fileLeaf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut >= 0 ? path.slice(cut + 1) : path;
}

interface FileMentionSpan {
  readonly start: number;
  readonly end: number;
  readonly path: string;
}

function findFileMentionSpans(text: string): FileMentionSpan[] {
  FILE_MENTION_RE.lastIndex = 0;
  const spans: FileMentionSpan[] = [];
  let match = FILE_MENTION_RE.exec(text);
  while (match !== null) {
    const prefix = match[1] ?? '';
    const filePath = match[2] ?? '';
    const start = match.index + prefix.length;
    spans.push({ start, end: start + 1 + filePath.length, path: filePath });
    match = FILE_MENTION_RE.exec(text);
  }
  return spans;
}

/**
 * Open the session a pill denotes. Id-shaped labels (`@session:ses_42`, bare
 * `@ses_42`) navigate directly; title labels resolve through the same search
 * endpoint the composer uses, so either composed token form opens its session.
 */
function openSessionMention(token: SessionMentionToken): void {
  if (token.sessionId !== null) {
    navigate({ kind: 'session', sessionId: token.sessionId });
    return;
  }
  void (async () => {
    const deadline = withDeadline(10_000);
    try {
      const params = new URLSearchParams({ q: token.label, limit: '1' });
      const res = await fetch(`/api/sessions/search?${params.toString()}`, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        signal: deadline.signal,
      });
      if (!res.ok) return;
      const hit = parseSessionSearchHits(await res.json())[0];
      if (hit !== undefined) navigate({ kind: 'session', sessionId: hit.sessionId });
    } catch {
      // A mention that cannot be resolved stays readable prose.
    } finally {
      deadline.cleanup();
    }
  })();
}

function renderPlainWithMentions(text: string): ReactNode {
  const sessionTokens = findSessionMentionTokens(text);
  const fileSpans = findFileMentionSpans(text);
  if (sessionTokens.length === 0 && fileSpans.length === 0) return text;

  type Span =
    | { kind: 'session'; start: number; end: number; token: SessionMentionToken }
    | { kind: 'file'; start: number; end: number; path: string };
  const spans: Span[] = [
    ...sessionTokens.map((token): Span => ({ kind: 'session', start: token.start, end: token.end, token })),
    ...fileSpans.map((span): Span => ({ kind: 'file', ...span })),
  ].sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) nodes.push(text.slice(cursor, span.start));
    if (span.kind === 'file') {
      nodes.push(
        <span
          key={`fm-${span.start}-${span.path}`}
          data-file-mention={span.path}
          title={span.path}
          className="mx-0.5 inline-flex max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-md border border-border/75 bg-card/90 px-1.5 py-0.5 align-baseline font-mono text-ui-xs font-medium text-foreground"
        >
          {renderFileGlyph({ name: fileLeaf(span.path) }, 12, 'shrink-0 text-muted-foreground')}
          <span className="truncate">@{span.path}</span>
        </span>,
      );
    } else {
      const { token } = span;
      nodes.push(
        <Button
          key={`sm-${span.start}-${token.raw}`}
          type="button"
          variant="ghost"
          size="xs"
          data-session-mention={token.raw}
          data-session-id={token.sessionId ?? token.label}
          title={`Open session ${token.sessionId ?? token.label}`}
          onClick={() => openSessionMention(token)}
          className="mx-0.5 h-auto min-h-0 max-w-full min-w-0 gap-1 overflow-hidden rounded-md border border-border/75 bg-card/90 px-1.5 py-0.5 align-baseline font-mono text-ui-xs font-medium text-foreground hover:bg-muted"
        >
          <ChatCircle size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{token.raw}</span>
        </Button>,
      );
    }
    cursor = span.end;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/**
 * Assistant/user prose. User prompts render verbatim (with `@file` and
 * `@session:` mention pills); assistant prose renders safe pure-React
 * Markdown (no HTML parsing, no `dangerouslySetInnerHTML`).
 */
export function TextBlockView({ block, plain = false }: { block: TextBlock; plain?: boolean }) {
  if (plain) {
    return (
      <div
        data-block="text"
        className="min-w-0 max-w-full text-ui-md leading-[1.6] whitespace-pre-wrap touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
      >
        {renderPlainWithMentions(block.text)}
      </div>
    );
  }
  return <Markdown text={block.text} />;
}
