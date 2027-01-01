import {
  type Block,
  type MessageCoordinationTarget,
  type MessagePromptReference,
  type MessageSessionMention,
  type PromptReference,
  segmentPromptText,
} from '@dirijen/web-sdk';
import {
  Button,
  LiveAppear,
  Popover,
  PopoverContent,
  PopoverTrigger,
  renderFileGlyph,
} from '@dirijen/web-sdk/ui';
import { ChatCircle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  findSessionMentionTokens,
  type SessionMentionToken,
  sessionMentionToken,
} from '../composer/completion-logic.ts';
import { MENTION_ICON_CLASS } from '../composer/reference-chip.ts';
import {
  GenericPromptReferencePreview,
  promptReferenceFromMessageReference,
  referenceChipLabel,
  renderPromptReferenceNode,
  renderReferenceIcon,
  usePromptReferencePresentations,
} from '../composer/reference-presentations.tsx';
import { createCallSessionSearch, type SessionSearchFetcher } from '../composer/session-mention-provider.tsx';
import { AgentIcon } from '../coordination/agent-icon.tsx';
import { CoordinationTargetChip } from '../coordination/message-target-chips.tsx';
import { findCoordinationTargetSpans } from '../coordination/target-mentions.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { navigate } from '../router/use-route.ts';
import { Markdown } from './markdown.tsx';

type TextBlock = Extract<Block, { type: 'text' }>;

/** What the carrying prompt knows about its mentions, so prose can draw them as chips. */
interface MentionContext {
  readonly search: SessionSearchFetcher | undefined;
  readonly sessionMentions?: readonly MessageSessionMention[] | undefined;
  readonly promptReferences?: readonly MessagePromptReference[] | undefined;
  readonly coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  /** Session owning the delegation targets. */
  readonly sessionId?: string | undefined;
}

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
function openSessionMention(
  token: SessionMentionToken,
  search: SessionSearchFetcher | undefined,
  resolvedId?: string | undefined,
): void {
  const id = resolvedId ?? token.sessionId;
  if (id !== null && id !== undefined) {
    navigate({ kind: 'session', sessionId: id });
    return;
  }
  if (search === undefined) return;
  void (async () => {
    try {
      const hit = (await search(token.label, { limit: 1 }))[0];
      if (hit !== undefined) navigate({ kind: 'session', sessionId: hit.sessionId });
    } catch {
      // A mention that cannot be resolved stays readable prose.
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
  const app = useOptionalApp();
  const presentations = usePromptReferencePresentations();
  const resolveUrl = app?.client.attachmentUrl;
  if (matchedRef === undefined) {
    return (
      <Button asChild variant="mention" size="mention">
        <span data-file-mention={path} title={path}>
          <span className={MENTION_ICON_CLASS}>
            {renderFileGlyph({ name: fileLeaf(path) }, 14, 'shrink-0 text-muted-foreground')}
          </span>
          <span className="min-w-0 wrap-anywhere">{path}</span>
        </span>
      </Button>
    );
  }

  const reference = promptReferenceFromMessageReference(matchedRef);
  const presentation = presentations.get(reference.kind);
  const spec = presentation?.spec;
  // The design chip names the file ("login-page.tsx"); the full path stays in the title.
  const displayName = referenceChipLabel(spec, reference);
  const snippetLines =
    reference.snippet !== undefined && reference.snippet !== '' ? reference.snippet.split('\n').length : 0;
  const renderContext = { reference, layout: 'inline' as const, resolveUrl };
  const preview =
    spec?.renderPreview !== undefined
      ? renderPromptReferenceNode(presentation, spec.renderPreview({ reference, resolveUrl }))
      : null;

  return (
    <Popover>
      <PopoverTrigger
        type="button"
        variant="mention"
        size="mention"
        data-file-mention={path}
        title={reference.detail}
      >
        <span className={MENTION_ICON_CLASS}>{renderReferenceIcon(presentation, renderContext)}</span>
        <span className="min-w-0 wrap-anywhere">{displayName}</span>
        {reference.context !== undefined && reference.context !== '' ? (
          <span className="shrink-0 type-identifier text-muted-foreground">{reference.context}</span>
        ) : snippetLines > 1 ? (
          <span className="shrink-0 type-identifier text-muted-foreground">{snippetLines}L</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-104 popover-max-w p-3">
        {preview ?? <GenericPromptReferencePreview reference={reference} presentation={presentation} />}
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
    ...(ref.data !== undefined ? { data: ref.data } : {}),
  };
}

function renderPlainSegment(segmentText: string, offsetKey: number, context: MentionContext): ReactNode {
  const { search, sessionMentions, promptReferences, sessionId } = context;
  const targetSpans = findCoordinationTargetSpans(segmentText, context.coordinationTargets ?? []);
  const sessionTokens = findSessionMentionTokens(segmentText);
  const fileSpans = findFileMentionSpans(segmentText);
  const agentSpans = findAgentMentionSpans(segmentText);
  if (
    targetSpans.length === 0 &&
    sessionTokens.length === 0 &&
    fileSpans.length === 0 &&
    agentSpans.length === 0
  ) {
    return segmentText;
  }

  type Span =
    | { kind: 'session'; start: number; end: number; token: SessionMentionToken }
    | { kind: 'file'; start: number; end: number; path: string; rawToken: string }
    | { kind: 'agent'; start: number; end: number; mode: 'spawn' | 'agent'; label: string }
    | { kind: 'target'; start: number; end: number; target: MessageCoordinationTarget };
  // The sort is stable, so a known target beats the generic agent pill for the same token.
  const spans: Span[] = [
    ...targetSpans.map((span): Span => ({ kind: 'target', ...span })),
    ...sessionTokens.map((token): Span => ({ kind: 'session', start: token.start, end: token.end, token })),
    ...fileSpans.map((span): Span => ({ kind: 'file', ...span })),
    ...agentSpans.map((span): Span => ({ kind: 'agent', ...span })),
  ].sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) nodes.push(segmentText.slice(cursor, span.start));
    if (span.kind === 'target') {
      nodes.push(
        <CoordinationTargetChip
          key={`ct-${offsetKey}-${span.start}-${span.target.referenceId}`}
          sessionId={sessionId}
          target={span.target}
          layout="inline"
        />,
      );
    } else if (span.kind === 'agent') {
      nodes.push(
        <Button key={`am-${offsetKey}-${span.start}-${span.label}`} asChild variant="mention" size="mention">
          <span data-agent-mention={span.mode}>
            <span className={MENTION_ICON_CLASS}>
              <AgentIcon size={14} />
            </span>
            <span className="min-w-0 wrap-anywhere">{span.label}</span>
          </span>
        </Button>,
      );
    } else if (span.kind === 'file') {
      // Only a real prompt reference earns a chip; a bare "@path" typed in prose stays text.
      const matchedRef = matchPromptReferenceForToken(span.rawToken, span.path, promptReferences);
      if (matchedRef === undefined) {
        nodes.push(segmentText.slice(span.start, span.end));
      } else {
        nodes.push(
          <InlineTranscriptReferencePill
            key={`fm-${offsetKey}-${span.start}-${span.path}`}
            path={span.path}
            matchedRef={matchedRef}
          />,
        );
      }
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
          variant="mention"
          size="mention"
          data-session-mention={token.raw}
          data-session-id={targetSessionId}
          title={`Open session ${displayLabel}`}
          onClick={() => openSessionMention(token, search, matchedSession?.sessionId)}
        >
          <span className={MENTION_ICON_CLASS}>
            {matchedSession?.adapterId ? (
              <AgentIcon adapterId={matchedSession.adapterId} size={14} />
            ) : (
              <ChatCircle size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 wrap-anywhere">{displayLabel}</span>
        </Button>,
      );
    }
    cursor = span.end;
  }
  if (cursor < segmentText.length) nodes.push(segmentText.slice(cursor));
  return nodes;
}

function renderPlainWithMentions(text: string, context: MentionContext): ReactNode {
  const { promptReferences } = context;
  const adaptedRefs = (promptReferences ?? [])
    .map((ref) => ({ raw: ref, adapted: toPromptReferenceAdapter(ref) }))
    .filter(
      (entry): entry is { raw: MessagePromptReference; adapted: PromptReference } => entry.adapted !== null,
    );

  if (adaptedRefs.length === 0) {
    return renderPlainSegment(text, 0, context);
  }

  const byId = new Map<string, MessagePromptReference>(adaptedRefs.map((e) => [e.raw.id, e.raw]));
  const segments = segmentPromptText(
    text,
    adaptedRefs.map((e) => e.adapted),
  );
  if (segments.length === 1 && segments[0]?.kind === 'text') {
    return renderPlainSegment(text, 0, context);
  }

  return segments.map((seg) => {
    if (seg.kind === 'text') {
      return renderPlainSegment(seg.text, seg.start, context);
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
  coordinationTargets,
  sessionId,
  live = false,
  appearKey,
  search: searchOverride,
}: {
  block: TextBlock;
  plain?: boolean;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
  coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
  /** Injectable session search port; defaults to the app client's transport call. */
  search?: SessionSearchFetcher | undefined;
}) {
  const app = useOptionalApp();
  if (plain) {
    const search = searchOverride ?? createCallSessionSearch(app?.client.call);
    return (
      <div
        data-block="text"
        className="min-w-0 max-w-full type-body whitespace-pre-wrap touch-or-compact:text-ui-lg wrap-anywhere"
      >
        {renderPlainWithMentions(block.text, {
          search,
          sessionMentions,
          promptReferences,
          coordinationTargets,
          sessionId,
        })}
      </div>
    );
  }
  return (
    <LiveAppear live={live && appearKey !== undefined} appearKey={appearKey} className="min-w-0">
      <Markdown text={block.text} live={live} sessionId={sessionId} appearKeyPrefix={appearKey} />
    </LiveAppear>
  );
}
