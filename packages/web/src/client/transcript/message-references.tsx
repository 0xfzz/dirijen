/** The references and session mentions a sent message carried. */

import type { MessagePromptReference, MessageSessionMention } from '@dirijen/web-sdk';
import { Button, defineSurface, Popover, PopoverContent, PopoverTrigger } from '@dirijen/web-sdk/ui';
import { ChatCircle } from '@phosphor-icons/react';
import {
  GenericPromptReferencePreview,
  promptReferenceFromMessageReference,
  referenceChipLabel,
  renderPromptReferenceNode,
  renderReferenceIcon,
  usePromptReferencePresentations,
} from '../composer/reference-presentations.tsx';
import { AgentIcon } from '../coordination/agent-icon.tsx';
import { splitRawLines } from '../lib/text-lines.ts';
import { navigate } from '../router/use-route.ts';

/** The session's harness when the message recorded it, else a plain chat. */
function SessionIcon({ adapterId }: { readonly adapterId: string | undefined }) {
  if (adapterId === undefined) {
    return <ChatCircle size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
  return <AgentIcon adapterId={adapterId} size={14} />;
}

function TranscriptPromptReferenceChip({
  reference: rawReference,
  resolveUrl,
}: {
  readonly reference: MessagePromptReference;
  readonly resolveUrl?: ((url: string) => string) | undefined;
}) {
  const presentations = usePromptReferencePresentations();
  const reference = promptReferenceFromMessageReference(rawReference);
  const presentation = presentations.get(reference.kind);
  const spec = presentation?.spec;
  const snippetLines =
    reference.snippet !== undefined && reference.snippet !== '' ? splitRawLines(reference.snippet).length : 0;
  const renderContext = { reference, layout: 'bar' as const, resolveUrl };
  const preview =
    spec?.renderPreview !== undefined
      ? renderPromptReferenceNode(presentation, spec.renderPreview({ reference, resolveUrl }))
      : null;
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        variant="mention-chip"
        size="mention-chip"
        data-ui="message-prompt-reference"
        data-reference-kind={reference.kind}
        title={reference.detail}
      >
        {spec?.renderChipContent !== undefined ? (
          renderPromptReferenceNode(presentation, spec.renderChipContent(renderContext))
        ) : (
          <>
            {renderReferenceIcon(presentation, renderContext)}
            <span className="min-w-0 max-w-full truncate">{referenceChipLabel(spec, reference)}</span>
            {reference.context !== undefined && reference.context !== '' ? (
              <span className="shrink-0 type-identifier text-muted-foreground">{reference.context}</span>
            ) : snippetLines > 1 ? (
              <span className="shrink-0 type-identifier text-muted-foreground">{snippetLines}L</span>
            ) : null}
          </>
        )}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-104 popover-max-w p-3">
        {preview ?? <GenericPromptReferencePreview reference={reference} presentation={presentation} />}
      </PopoverContent>
    </Popover>
  );
}

function PromptReferencesStripView({
  references,
  resolveUrl,
}: {
  references: readonly MessagePromptReference[];
  resolveUrl?: ((url: string) => string) | undefined;
}) {
  return (
    <div
      data-ui="message-prompt-references"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {references.map((ref) => (
        <TranscriptPromptReferenceChip key={ref.id} reference={ref} resolveUrl={resolveUrl} />
      ))}
    </div>
  );
}

function SessionMentionsStripView({ mentions }: { mentions: readonly MessageSessionMention[] }) {
  return (
    <div
      data-ui="message-session-mentions"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {mentions.map((mention) => (
        <Button
          key={mention.sessionId}
          type="button"
          variant="mention-chip"
          size="mention-chip"
          data-ui="message-session-mention"
          data-session-id={mention.sessionId}
          title={`Open session ${mention.title} (${[mention.sessionId, mention.adapterId].filter(Boolean).join(' · ')})`}
          onClick={() => navigate({ kind: 'session', sessionId: mention.sessionId })}
        >
          <SessionIcon adapterId={mention.adapterId} />
          <span className="min-w-0 max-w-full truncate">{mention.title}</span>
        </Button>
      ))}
    </div>
  );
}

export const PromptReferencesStrip = defineSurface('transcript.promptReferences', PromptReferencesStripView);
export const SessionMentionsStrip = defineSurface('transcript.sessionMentions', SessionMentionsStripView);
