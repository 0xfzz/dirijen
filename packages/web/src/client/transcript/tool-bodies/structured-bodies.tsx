import {
  isMeaningfulToolValue,
  type ToolContent,
  type ToolFact,
  type ToolFileChange,
  type ToolMediaRef,
  type ToolSubject,
} from '@dirijen/web-sdk';
import { Button, CopyButton } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { splitTextLines } from '@/lib/text-lines.ts';
import {
  isDeclarativeToolContent,
  ToolChecklistBlock,
  ToolCodeBlock,
  ToolMarkdownBlock,
  ToolTableBlock,
} from './content-blocks.tsx';
import { FileChangeBody } from './file-change-body.tsx';
import { MediaFallbackCard, ToolMediaGallery, workspaceImageUrl } from './media-gallery.tsx';
import {
  FactRows,
  RawDisclosure,
  ToolInputBlock,
  ToolSectionLabel,
  ToolText,
  withOccurrence,
} from './parts.tsx';
import { ShellBody } from './shell-body.tsx';

export interface StructuredBodyProps {
  readonly operation: string;
  readonly subject?: ToolSubject | undefined;
  readonly facts: readonly ToolFact[];
  readonly texts: readonly string[];
  readonly media: readonly ToolMediaRef[];
  readonly changes: readonly ToolFileChange[];
  readonly content: readonly ToolContent[];
  readonly path?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly status: string;
  readonly error?: string | undefined;
  readonly input?: unknown;
  readonly activityInput?: unknown;
  readonly result?: unknown;
  readonly output?: string | undefined;
}

function hasSubject(subject: ToolSubject | undefined): boolean {
  return subject !== undefined && subject.type !== 'none';
}

function DeclarativeExtras({ content }: { content: readonly ToolContent[] }) {
  const extras = content.filter(isDeclarativeToolContent);
  return extras.length > 0 ? <ToolContentList content={extras} /> : null;
}

function MissingSubjectInput({
  subject,
  input,
}: {
  readonly subject?: ToolSubject | undefined;
  readonly input: unknown;
}) {
  if (hasSubject(subject) || !isMeaningfulToolValue(input, { emptyArrayIsMeaningful: true })) return null;
  return <ToolInputBlock value={input} label="Input" />;
}

function subjectQuery(subject: ToolSubject | undefined): string | undefined {
  if (subject?.type === 'search') return subject.query;
  if (subject?.type === 'url') return subject.url;
  if (subject?.type === 'command') return subject.command;
  if (subject?.type === 'text') return subject.text;
  return undefined;
}

function SearchMatches({ text, label }: { text: string; label: string }) {
  const lines = splitTextLines(text).filter((line) => line.trim() !== '');
  const [showAll, setShowAll] = useState(false);
  const keyed = withOccurrence(lines, (line) => line);
  const shown = showAll ? keyed : keyed.slice(0, 80);
  return (
    <div className="min-w-0 space-y-1.5">
      <ToolSectionLabel>{label}</ToolSectionLabel>
      {lines.length === 0 ? (
        <div className="text-ui-xs text-muted-foreground">No matches.</div>
      ) : (
        <ul
          data-no-swipe="true"
          className="max-h-72 space-y-0.5 overflow-auto overscroll-contain rounded-md border border-border bg-code p-1.5 type-code"
        >
          {shown.map(({ key, item: line }) => (
            <li key={key} className="truncate px-1 py-0.5" title={line}>
              {line}
            </li>
          ))}
        </ul>
      )}
      {lines.length > shown.length ? (
        <Button
          type="button"
          variant="ghost"
          size="2xs"
          onClick={() => setShowAll(true)}
          className="text-muted-foreground"
        >
          {`Show all ${lines.length} results`}
        </Button>
      ) : null}
    </div>
  );
}

function ErrorLine({ error }: { error: string }) {
  if (error.trim() === '') return null;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="type-overline text-destructive">Error</span>
        <CopyButton text={error} label="Copy error" />
      </div>
      <pre
        data-no-swipe="true"
        className="overflow-auto rounded-md border border-destructive-border bg-destructive-soft p-2.5 type-code whitespace-pre-wrap wrap-anywhere text-destructive"
      >
        {error}
      </pre>
    </div>
  );
}

/** Shell operation body wrapper around the streaming output pane. */
export function ShellStructuredBody(props: StructuredBodyProps) {
  const command = props.subject?.type === 'command' ? props.subject.command : undefined;
  const cwd = props.subject?.type === 'command' ? props.subject.cwd : undefined;
  const effectiveInput = props.activityInput ?? props.input;
  return (
    <div className="min-w-0 space-y-2.5">
      <ShellBody
        command={command}
        cwd={cwd}
        input={effectiveInput}
        output={props.output}
        streaming={props.status === 'in_progress'}
        facts={props.facts}
        error={props.error}
      />
      <DeclarativeExtras content={props.content} />
    </div>
  );
}

function confirmsChange(text: string, changes: StructuredBodyProps['changes']): boolean {
  const line = text.trim();
  if (line.includes('\n') || line.length > 200) return false;
  return changes.some((change) => line.includes(change.path.slice(change.path.lastIndexOf('/') + 1)));
}

/** Edit/write/delete/move body: shared file-change surface plus any extra content. */
export function FileChangeStructuredBody(props: StructuredBodyProps) {
  // A one-line "edited <file>" says nothing the diff above doesn't.
  const remainingText = props.texts.filter((text) => text !== '' && !confirmsChange(text, props.changes));
  const effectiveInput = props.activityInput ?? props.input;
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-edit">
      <FileChangeBody changes={props.changes} namedByCard />
      {props.changes.length === 0 ? (
        <MissingSubjectInput subject={props.subject} input={effectiveInput} />
      ) : null}
      <DeclarativeExtras content={props.content} />
      {withOccurrence(remainingText, (text) => text).map(({ key, item: text }) => (
        <ToolText key={key} text={text} label="Content" maxLines={24} />
      ))}
      <FactRows facts={props.facts.filter((fact) => !/^path$/i.test(fact.label))} />
      <ErrorLine error={props.error ?? ''} />
    </div>
  );
}

/** Composable mixed-content list, keyed by canonical content type. */
export function ToolContentList({ content }: { content: readonly ToolContent[] }) {
  const keyed = withOccurrence(content, (item) => {
    if (item.type === 'text') return `text:${item.label ?? ''}:${item.text}`;
    if (item.type === 'markdown') return `markdown:${item.label ?? ''}:${item.markdown}`;
    if (item.type === 'code') return `code:${item.label ?? ''}:${item.filename ?? ''}:${item.code}`;
    if (item.type === 'checklist') return `checklist:${item.label ?? ''}:${item.items.length}`;
    if (item.type === 'table')
      return `table:${item.label ?? ''}:${item.columns.join(',')}:${item.rows.length}`;
    if (item.type === 'diff') return `diff:${item.change.path}:${item.change.unified?.slice(0, 32) ?? ''}`;
    return `media:${item.mediaId}:${item.name ?? ''}:${item.mediaType}`;
  });
  return (
    <div className="min-w-0 space-y-2.5">
      {keyed.map(({ key, item }) => {
        if (item.type === 'text') {
          return <ToolText key={key} text={item.text} label={item.label ?? 'Content'} maxLines={24} />;
        }
        if (item.type === 'markdown') {
          return <ToolMarkdownBlock key={key} markdown={item.markdown} label={item.label} />;
        }
        if (item.type === 'code') {
          return (
            <ToolCodeBlock
              key={key}
              code={item.code}
              language={item.language}
              filename={item.filename}
              label={item.label}
            />
          );
        }
        if (item.type === 'checklist') {
          return <ToolChecklistBlock key={key} items={item.items} label={item.label} />;
        }
        if (item.type === 'table') {
          return <ToolTableBlock key={key} columns={item.columns} rows={item.rows} label={item.label} />;
        }
        if (item.type === 'diff') {
          return <FileChangeBody key={key} changes={[item.change]} />;
        }
        return (
          <ToolMediaGallery
            key={key}
            media={[
              {
                mediaId: item.mediaId,
                mediaType: item.mediaType,
                ...(item.name !== undefined ? { name: item.name } : {}),
                ...(item.width !== undefined ? { width: item.width } : {}),
                ...(item.height !== undefined ? { height: item.height } : {}),
                ...(item.bytes !== undefined ? { bytes: item.bytes } : {}),
              },
            ]}
          />
        );
      })}
    </div>
  );
}

export function ReadBody({
  texts,
  media,
  content,
  path,
  sessionId,
  subject,
  input,
  activityInput,
  facts,
  error,
}: StructuredBodyProps) {
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-read">
      <MissingSubjectInput subject={subject} input={activityInput ?? input} />
      {media.length > 0 ? <ToolMediaGallery media={media} path={path} sessionId={sessionId} /> : null}
      {media.length === 0 &&
      path !== undefined &&
      sessionId !== undefined &&
      workspaceImageUrl(sessionId, path) !== undefined ? (
        <ToolMediaGallery media={[]} path={path} sessionId={sessionId} />
      ) : null}
      {media.length === 0 &&
      path !== undefined &&
      texts.length === 0 &&
      (sessionId === undefined || workspaceImageUrl(sessionId, path) === undefined) ? (
        <MediaFallbackCard path={path} />
      ) : null}
      <DeclarativeExtras content={content} />
      {withOccurrence(texts, (text) => text).map(({ key, item: text, occurrence }) => (
        <ToolText key={key} text={text} label={occurrence === 0 ? 'File content' : 'Content'} maxLines={30} />
      ))}
      <FactRows facts={facts.filter((fact) => fact.label !== 'path')} />
      <ErrorLine error={error ?? ''} />
    </div>
  );
}

export function SearchBody({
  texts,
  content: blocks,
  facts,
  error,
  output,
  subject,
  input,
  activityInput,
}: StructuredBodyProps) {
  const query =
    subject?.type === 'search'
      ? subject.glob !== undefined
        ? `${subject.query} (${subject.glob})`
        : subject.query
      : subjectQuery(subject);
  const content = texts.length > 0 ? texts : output !== undefined && output !== '' ? [output] : [];
  const hasDeclarative = blocks.some(isDeclarativeToolContent);
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-search">
      {query !== undefined ? (
        <div className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
          <span>Query</span>
          <code className="min-w-0 truncate rounded bg-muted/50 px-1.5 py-0.5 type-identifier text-foreground">
            {query}
          </code>
        </div>
      ) : (
        <MissingSubjectInput subject={subject} input={activityInput ?? input} />
      )}
      <DeclarativeExtras content={blocks} />
      {content.length > 0 ? (
        withOccurrence(content, (text) => text).map(({ key, item: text, occurrence }) => (
          <SearchMatches key={key} text={text} label={occurrence === 0 ? 'Results' : 'Output'} />
        ))
      ) : !hasDeclarative ? (
        <div className="text-ui-xs text-muted-foreground">No results reported.</div>
      ) : null}
      <FactRows facts={facts} />
      <ErrorLine error={error ?? ''} />
    </div>
  );
}

export function FetchBody({
  texts,
  content,
  facts,
  error,
  subject,
  input,
  activityInput,
}: StructuredBodyProps) {
  const url = subject?.type === 'url' ? subject.url : subjectQuery(subject);
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-fetch">
      {url !== undefined ? (
        /^https?:\/\//i.test(url) ? (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block max-w-full truncate text-ui-sm text-info underline-offset-2 hover:underline"
          >
            {url}
          </a>
        ) : (
          <div className="min-w-0 truncate type-identifier text-ui-sm text-foreground">{url}</div>
        )
      ) : (
        <MissingSubjectInput subject={subject} input={activityInput ?? input} />
      )}
      <DeclarativeExtras content={content} />
      {withOccurrence(texts, (text) => text).map(({ key, item: text, occurrence }) => (
        <ToolText key={key} text={text} label={occurrence === 0 ? 'Excerpt' : 'Content'} maxLines={12} />
      ))}
      <FactRows facts={facts} />
      <ErrorLine error={error ?? ''} />
    </div>
  );
}

export function AgentBody({
  texts,
  content: blocks,
  facts,
  error,
  subject,
  input,
  activityInput,
  output,
}: StructuredBodyProps) {
  const title =
    subject?.type === 'agent'
      ? (subject.title ?? subject.agentId)
      : subject?.type === 'question'
        ? subject.question
        : subject?.type === 'text'
          ? subject.text
          : undefined;
  const content = texts.length > 0 ? texts : output !== undefined && output !== '' ? [output] : [];
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-agent">
      {title !== undefined ? (
        <div className="text-ui-sm text-foreground">{title}</div>
      ) : (
        <MissingSubjectInput subject={subject} input={activityInput ?? input} />
      )}
      <DeclarativeExtras content={blocks} />
      {withOccurrence(content, (text) => text).map(({ key, item: text, occurrence }) => (
        <ToolText key={key} text={text} label={occurrence === 0 ? 'Output' : 'Content'} maxLines={24} />
      ))}
      <FactRows facts={facts} />
      <ErrorLine error={error ?? ''} />
    </div>
  );
}

export function MediaBody({
  media,
  content,
  path,
  sessionId,
  subject,
  input,
  activityInput,
  facts,
  error,
}: StructuredBodyProps) {
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-media">
      <MissingSubjectInput subject={subject} input={activityInput ?? input} />
      <ToolMediaGallery media={media} path={path} sessionId={sessionId} />
      <DeclarativeExtras content={content} />
      <FactRows facts={facts} />
      <ErrorLine error={error ?? ''} />
    </div>
  );
}

export function GenericBody({
  texts,
  media,
  content,
  path,
  sessionId,
  subject,
  facts,
  error,
  input,
  activityInput,
  result,
  output,
  operation,
}: StructuredBodyProps) {
  const effectiveInput = activityInput ?? input;
  const hasInput = isMeaningfulToolValue(effectiveInput, { emptyArrayIsMeaningful: true });
  const hasDeclarative = content.some(isDeclarativeToolContent);
  // Show structured Input directly on `mcp`/`other` (or any op missing its primary subject),
  // unless a rich declarative block already represents the payload cleanly.
  const showInput = hasInput && (!hasDeclarative || operation === 'mcp' || !hasSubject(subject));
  const showRaw =
    (operation === 'mcp' || operation === 'other') &&
    (result !== undefined ||
      (!showInput && input !== undefined) ||
      (content.length === 0 && output !== undefined));
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-generic">
      <FactRows facts={facts} />
      {showInput ? <ToolInputBlock value={effectiveInput} label="Input" /> : null}
      {content.length > 0 ? (
        <ToolContentList content={content} />
      ) : media.length > 0 || texts.length > 0 ? (
        <>
          {media.length > 0 ? <ToolMediaGallery media={media} path={path} sessionId={sessionId} /> : null}
          {withOccurrence(texts, (text) => text).map(({ key, item: text, occurrence }) => (
            <ToolText key={key} text={text} label={occurrence === 0 ? 'Output' : 'Content'} maxLines={24} />
          ))}
        </>
      ) : null}
      <ErrorLine error={error ?? ''} />
      {showRaw ? (
        <RawDisclosure
          input={showInput ? undefined : input}
          result={result}
          output={content.length > 0 ? undefined : output}
        />
      ) : null}
    </div>
  );
}
