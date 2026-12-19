import {
  type Block,
  type MessagePromptReference,
  type MessageSessionMention,
  type PromptReference,
  segmentPromptText,
} from '@dirijen/web-sdk';
import { withDeadline } from '@dirijen/web-sdk/client';
import { Badge, Button, Popover, PopoverContent, PopoverTrigger, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { ChatCircle, Code, FolderSimple, GitDiff, UserSwitch } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  findSessionMentionTokens,
  parseSessionSearchHits,
  type SessionMentionToken,
  sessionMentionToken,
} from '../composer/completion-logic.ts';
import { referenceChipVariants } from '../composer/reference-chip.ts';
import { ConnectedAgentAvatar } from '../coordination/connected-agent-avatar.tsx';
import { navigate } from '../router/use-route.ts';
import { Markdown } from './markdown.tsx';

type TextBlock = Extract<Block, { type: 'text' }>;

const AGENT_MENTION_RE = /(^|[\s([{'"`,])@(spawn|agent):([\w.-]+)/g;

function findAgentMentionSpans(
  text: string,
): Array<{ start: number; end: number; mode: 'spawn' | 'agent'; label: string }> {
  const spans: Array<{ start: number; end: number; mode: 'spawn' | 'agent'; label: string }> = [];
  AGENT_MENTION_RE.lastIndex = 0;
  for (let match = AGENT_MENTION_RE.exec(text); match !== null; match = AGENT_MENTION_RE.exec(text)) {
    const prefixLen = match[1]?.length ?? 0;
    const mode = match[2] === 'agent' ? 'agent' : 'spawn';
    const label = match[3] ?? '';
    if (label === '') continue;
    spans.push({
      start: match.index + prefixLen,
      end: match.index + match[0].length,
      mode,
      label,
    });
  }
  return spans;
}

const FILE_MENTION_RE =
  /(^|[\s([{'"`,])@((?:[A-Za-z0-9._~/-]*\/[A-Za-z0-9._~/-]+|[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}|[A-Za-z0-9._-]+(?=(?::\d+(?:-\d+)?)(?:#\d+)?))(?::\d+(?:-\d+)?)?(?:#\d+)?)(?=$|[\s)\]}'",.!?:;])/g;

function fileLeaf(path: string): string {
  const withoutAnchor = path.replace(/#\d+$/, '').replace(/:\d+(?:-\d+)?$/, '');
  const cut = withoutAnchor.lastIndexOf('/');
  return cut >= 0 ? withoutAnchor.slice(cut + 1) : withoutAnchor;
}

interface FileMentionSpan {
  readonly start: number;
  readonly end: number;
  readonly path: string;
  readonly rawToken: string;
}

function findFileMentionSpans(text: string): FileMentionSpan[] {
  FILE_MENTION_RE.lastIndex = 0;
  const spans: FileMentionSpan[] = [];
  let match = FILE_MENTION_RE.exec(text);
  while (match !== null) {
    const prefix = match[1] ?? '';
    const filePath = match[2] ?? '';
    const start = match.index + prefix.length;
    const rawToken = `@${filePath}`;
    spans.push({ start, end: start + rawToken.length, path: filePath, rawToken });
    match = FILE_MENTION_RE.exec(text);
  }
  return spans;
}

function matchPromptReferenceForToken(
  rawToken: string,
  path: string,
  promptReferences: readonly MessagePromptReference[] | undefined,
): MessagePromptReference | undefined {
  if (!promptReferences || promptReferences.length === 0) return undefined;
  return (
    promptReferences.find((ref) => ref.token === rawToken) ??
    promptReferences.find((ref) => `@${ref.name}` === rawToken) ??
    promptReferences.find((ref) => (ref.relPath ?? ref.path) === path)
  );
}

function matchSessionMentionForToken(
  token: SessionMentionToken,
  sessionMentions: readonly MessageSessionMention[] | undefined,
): MessageSessionMention | undefined {
  if (!sessionMentions || sessionMentions.length === 0) return undefined;
  if (token.sessionId !== null) {
    const byId = sessionMentions.find((m) => m.sessionId === token.sessionId);
    if (byId !== undefined) return byId;
  }
  return sessionMentions.find((m) => sessionMentionToken(m.title) === token.raw);
}

/**
 * Open the session a pill denotes. Id-shaped labels (`@session:ses_42`, bare
 * `@ses_42`) navigate directly; title labels resolve through the same search
 * endpoint the composer uses, so either composed token form opens its session.
 */
function openSessionMention(token: SessionMentionToken, resolvedId?: string | undefined): void {
  const id = resolvedId ?? token.sessionId;
  if (id !== null && id !== undefined) {
    navigate({ kind: 'session', sessionId: id });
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

function InlineTranscriptReferencePill({
  path,
  matchedRef,
}: {
  readonly path: string;
  readonly matchedRef: MessagePromptReference | undefined;
}) {
  if (matchedRef === undefined) {
    return (
      <span
        data-file-mention={path}
        title={path}
        className={`${referenceChipVariants({ tone: 'neutral', layout: 'inline' })} mx-0.5 max-w-full min-w-0 font-mono font-medium`}
      >
        {renderFileGlyph({ name: fileLeaf(path) }, 12, 'shrink-0 text-muted-foreground')}
        <span className="truncate">@{path}</span>
      </span>
    );
  }

  const suffix =
    matchedRef.range === undefined
      ? ''
      : matchedRef.range.start === matchedRef.range.end
        ? `:${matchedRef.range.start}`
        : `:${matchedRef.range.start}-${matchedRef.range.end}`;
  const rawDisplayPath = matchedRef.relPath ? `${matchedRef.relPath}${suffix}` : matchedRef.name;
  const displayPath =
    matchedRef.kind === 'directory' && !rawDisplayPath.endsWith('/') ? `${rawDisplayPath}/` : rawDisplayPath;
  const snippetLines = matchedRef.snippet ? matchedRef.snippet.split('\n').length : 0;
  const icon =
    matchedRef.kind === 'git-diff' ? (
      <GitDiff size={12} className="shrink-0 text-warning" aria-hidden="true" />
    ) : matchedRef.kind === 'selection' ? (
      <Code size={12} className="shrink-0 text-primary" aria-hidden="true" />
    ) : matchedRef.kind === 'directory' ? (
      <FolderSimple size={12} className="shrink-0 text-primary/80" aria-hidden="true" />
    ) : (
      renderFileGlyph(
        { name: fileLeaf(matchedRef.path || matchedRef.name) },
        12,
        'shrink-0 text-muted-foreground',
      )
    );

  return (
    <Popover>
      <PopoverTrigger
        type="button"
        variant="ghost"
        size="xs"
        data-file-mention={path}
        title={matchedRef.detail}
        className="inline-flex items-center rounded-md border border-border bg-secondary/75 text-foreground hover:bg-secondary transition-colors max-w-64 gap-1 px-1.5 py-0.5 align-baseline text-ui-xs leading-tight mx-0.5 h-auto min-h-0 max-w-full min-w-0 font-mono font-medium"
      >
        {icon}
        <span className="truncate">{displayPath}</span>
        {matchedRef.context ? (
          <Badge variant="outline" size="sm" className="shrink-0 font-mono text-ui-2xs">
            {matchedRef.context}
          </Badge>
        ) : snippetLines > 1 ? (
          <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">{snippetLines}L</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-104 popover-max-w p-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" size="sm" className="text-ui-2xs">
              {matchedRef.kind === 'selection'
                ? 'Code selection'
                : matchedRef.kind === 'git-diff'
                  ? 'Git diff'
                  : matchedRef.kind === 'directory'
                    ? 'Folder'
                    : 'File'}
            </Badge>
            {matchedRef.context ? (
              <Badge variant="outline" size="sm" className="font-mono text-ui-2xs">
                {matchedRef.context}
              </Badge>
            ) : null}
          </div>
          <div
            className="truncate font-mono text-ui-xs font-medium text-foreground"
            title={matchedRef.detail}
          >
            {displayPath}
          </div>
          {matchedRef.snippet ? (
            <pre className="max-h-60 overflow-auto rounded-md border border-border bg-code p-2.5 font-mono text-ui-2xs leading-relaxed text-foreground">
              {matchedRef.snippet}
            </pre>
          ) : (
            <div className="text-ui-xs text-muted-foreground">
              {matchedRef.kind === 'directory'
                ? 'Referenced folder path attached to prompt.'
                : 'Referenced file path attached to prompt.'}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function toPromptReferenceAdapter(ref: MessagePromptReference): PromptReference | null {
  const token = ref.token?.trim() || (ref.name.trim() ? `@${ref.name.trim()}` : '');
  if (token === '') return null;
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    detail: ref.detail,
    token,
    path: ref.path,
    serialized: ref.detail,
    ...(ref.range !== undefined ? { range: ref.range } : {}),
    ...(ref.context !== undefined ? { context: ref.context } : {}),
    ...(ref.snippet !== undefined ? { snippet: ref.snippet } : {}),
  };
}

function renderPlainSegment(
  segmentText: string,
  offsetKey: number,
  sessionMentions?: readonly MessageSessionMention[] | undefined,
  promptReferences?: readonly MessagePromptReference[] | undefined,
): ReactNode {
  const sessionTokens = findSessionMentionTokens(segmentText);
  const fileSpans = findFileMentionSpans(segmentText);
  const agentSpans = findAgentMentionSpans(segmentText);
  if (sessionTokens.length === 0 && fileSpans.length === 0 && agentSpans.length === 0) return segmentText;

  type Span =
    | { kind: 'session'; start: number; end: number; token: SessionMentionToken }
    | { kind: 'file'; start: number; end: number; path: string; rawToken: string }
    | { kind: 'agent'; start: number; end: number; mode: 'spawn' | 'agent'; label: string };
  const spans: Span[] = [
    ...sessionTokens.map((token): Span => ({ kind: 'session', start: token.start, end: token.end, token })),
    ...fileSpans.map((span): Span => ({ kind: 'file', ...span })),
    ...agentSpans.map((span): Span => ({ kind: 'agent', ...span })),
  ].sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) nodes.push(segmentText.slice(cursor, span.start));
    if (span.kind === 'agent') {
      nodes.push(
        <span
          key={`am-${offsetKey}-${span.start}-${span.label}`}
          data-agent-mention={span.mode}
          className={referenceChipVariants({ tone: 'agent', layout: 'inline' })}
        >
          {span.mode === 'spawn' ? (
            <ConnectedAgentAvatar id={span.label} size={22} animation="none" />
          ) : (
            <UserSwitch size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="truncate font-medium">{span.label}</span>
        </span>,
      );
    } else if (span.kind === 'file') {
      const matchedRef = matchPromptReferenceForToken(span.rawToken, span.path, promptReferences);
      nodes.push(
        <InlineTranscriptReferencePill
          key={`fm-${offsetKey}-${span.start}-${span.path}`}
          path={span.path}
          matchedRef={matchedRef}
        />,
      );
    } else {
      const { token } = span;
      const matchedSession = matchSessionMentionForToken(token, sessionMentions);
      const displayLabel =
        matchedSession?.title ??
        (token.sessionId !== null || token.label.startsWith('ses_')
          ? token.label
          : token.label.replace(/-/g, ' '));
      const targetSessionId = matchedSession?.sessionId ?? token.sessionId ?? token.label;
      nodes.push(
        <Button
          key={`sm-${offsetKey}-${span.start}-${token.raw}`}
          type="button"
          variant="ghost"
          size="xs"
          data-session-mention={token.raw}
          data-session-id={targetSessionId}
          title={`Open session ${displayLabel}`}
          onClick={() => openSessionMention(token, matchedSession?.sessionId)}
          className="inline-flex items-center rounded-md border border-info-border bg-info-soft text-foreground hover:bg-info-soft/80 transition-colors max-w-64 gap-1 px-1.5 py-0.5 align-baseline text-ui-xs leading-tight mx-0.5 h-auto min-h-0 max-w-full min-w-0 font-sans font-medium touch-or-compact:min-h-9"
        >
          <ChatCircle size={12} className="shrink-0 text-info" aria-hidden="true" />
          <span className="truncate">{displayLabel}</span>
          {matchedSession?.adapterId ? (
            <Badge variant="outline" size="sm" className="shrink-0 font-mono text-ui-2xs">
              {matchedSession.adapterId}
            </Badge>
          ) : null}
        </Button>,
      );
    }
    cursor = span.end;
  }
  if (cursor < segmentText.length) nodes.push(segmentText.slice(cursor));
  return nodes;
}

function renderPlainWithMentions(
  text: string,
  sessionMentions?: readonly MessageSessionMention[] | undefined,
  promptReferences?: readonly MessagePromptReference[] | undefined,
): ReactNode {
  const adaptedRefs = (promptReferences ?? [])
    .map((ref) => ({ raw: ref, adapted: toPromptReferenceAdapter(ref) }))
    .filter(
      (entry): entry is { raw: MessagePromptReference; adapted: PromptReference } => entry.adapted !== null,
    );

  if (adaptedRefs.length === 0) {
    return renderPlainSegment(text, 0, sessionMentions, promptReferences);
  }

  const byId = new Map<string, MessagePromptReference>(adaptedRefs.map((e) => [e.raw.id, e.raw]));
  const segments = segmentPromptText(
    text,
    adaptedRefs.map((e) => e.adapted),
  );
  if (segments.length === 1 && segments[0]?.kind === 'text') {
    return renderPlainSegment(text, 0, sessionMentions, promptReferences);
  }

  return segments.map((seg) => {
    if (seg.kind === 'text') {
      return renderPlainSegment(seg.text, seg.start, sessionMentions, promptReferences);
    }
    const rawRef = byId.get(seg.reference.id);
    const mentionAttr = rawRef?.relPath ?? rawRef?.path ?? seg.reference.name;
    return (
      <InlineTranscriptReferencePill
        key={`pr-${seg.start}-${seg.reference.id}`}
        path={mentionAttr}
        matchedRef={rawRef}
      />
    );
  });
}

/**
 * Assistant/user prose. User prompts render verbatim (with `@file` and
 * `@session:` inline mention pills); assistant prose renders safe pure-React
 * Markdown (no HTML parsing, no `dangerouslySetInnerHTML`).
 */
export function TextBlockView({
  block,
  plain = false,
  sessionMentions,
  promptReferences,
}: {
  block: TextBlock;
  plain?: boolean;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
}) {
  if (plain) {
    return (
      <div
        data-block="text"
        className="min-w-0 max-w-full text-ui-md leading-(--ui-leading-body) whitespace-pre-wrap touch-or-compact:text-ui-lg wrap-anywhere"
      >
        {renderPlainWithMentions(block.text, sessionMentions, promptReferences)}
      </div>
    );
  }
  return <Markdown text={block.text} />;
}
