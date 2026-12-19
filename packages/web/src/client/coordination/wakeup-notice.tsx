/**
 * Compact transcript notice for `<dirijen_coordination_wakeup>` (and legacy
 * `[coordination wakeup]`) system-injected digests so they render as a
 * structured coordination update instead of a right-aligned user bubble.
 */

import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { ConnectedAgentAvatar } from './connected-agent-avatar.tsx';

export interface CoordinationWakeupEvent {
  readonly kind?: string | undefined;
  readonly messageId?: string | undefined;
  readonly from?: string | undefined;
  readonly text: string;
}

export interface ParsedCoordinationWakeup {
  readonly kind: 'ask' | 'lifecycle';
  readonly note?: string | undefined;
  readonly events: readonly CoordinationWakeupEvent[];
  readonly instructions?: string | undefined;
}

const WAKEUP_BLOCK_RE = /^<dirijen_coordination_wakeup\b([^>]*)>([\s\S]*?)<\/dirijen_coordination_wakeup>$/;
const EVENT_TAG_RE = /<event\b([^>]*)>([\s\S]*?)<\/event>/g;
const INSTRUCTIONS_TAG_RE = /<instructions\b[^>]*>([\s\S]*?)<\/instructions>/;
const ATTR_RE = /([a-zA-Z0-9_-]+)="([^"]*)"/g;

function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  for (let match = ATTR_RE.exec(raw); match !== null; match = ATTR_RE.exec(raw)) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) {
      attrs[key] = unescapeAttr(value);
    }
  }
  return attrs;
}

function unescapeBody(value: string): string {
  return value.trim().replace(/&lt;\//g, '</');
}

export function parseCoordinationWakeup(rawText: string): ParsedCoordinationWakeup | null {
  const trimmed = rawText.trim();
  if (trimmed === '') return null;

  const blockMatch = WAKEUP_BLOCK_RE.exec(trimmed);
  if (blockMatch !== null) {
    const attrs = parseAttributes(blockMatch[1] ?? '');
    const inner = blockMatch[2] ?? '';
    const events: CoordinationWakeupEvent[] = [];
    EVENT_TAG_RE.lastIndex = 0;
    for (let match = EVENT_TAG_RE.exec(inner); match !== null; match = EVENT_TAG_RE.exec(inner)) {
      const eventAttrs = parseAttributes(match[1] ?? '');
      const text = unescapeBody(match[2] ?? '');
      if (text === '') continue;
      events.push({
        ...(eventAttrs['kind'] !== undefined ? { kind: eventAttrs['kind'] } : {}),
        ...(eventAttrs['message-id'] !== undefined ? { messageId: eventAttrs['message-id'] } : {}),
        ...(eventAttrs['from'] !== undefined ? { from: eventAttrs['from'] } : {}),
        text,
      });
    }
    const instrMatch = INSTRUCTIONS_TAG_RE.exec(inner);
    const instructions = instrMatch?.[1] !== undefined ? unescapeBody(instrMatch[1]) : undefined;
    return {
      kind: attrs['kind'] === 'ask' ? 'ask' : 'lifecycle',
      ...(attrs['note'] !== undefined ? { note: attrs['note'] } : {}),
      events,
      ...(instructions !== undefined && instructions !== '' ? { instructions } : {}),
    };
  }

  // Backward-compatible fallback for historical transcripts recorded before `<dirijen_coordination_wakeup>`.
  if (trimmed.startsWith('[coordination wakeup]')) {
    const lines = trimmed
      .split('\n')
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const isAsk = lines.some((line) => line.startsWith('Pending coordination request'));
    const instructions = lines.find((line) => line.startsWith('Check `dirijen agent'));
    const events = lines
      .filter(
        (line) =>
          !line.startsWith('Pending coordination request') && !line.startsWith('Check `dirijen agent'),
      )
      .map((line) => ({ text: line.replace(/^- /, '') }));
    return {
      kind: isAsk ? 'ask' : 'lifecycle',
      events,
      ...(instructions !== undefined ? { instructions } : {}),
    };
  }

  return null;
}

export function CoordinationWakeupNotice({
  messageId,
  wakeup,
  at,
}: {
  readonly messageId: string;
  readonly wakeup: ParsedCoordinationWakeup;
  readonly at?: number | undefined;
}) {
  const [showInstructions, setShowInstructions] = useState(false);
  const isAsk = wakeup.kind === 'ask';
  const timeText = at !== undefined && at > 0 ? formatRelativeTime(at) : '';

  const notice = (
    <div
      data-slot="coordination-wakeup-notice"
      data-ui="coordination-wakeup-notice"
      data-kind={wakeup.kind}
      className={cn(
        'w-full rounded-xl border px-3 py-2 text-ui-xs',
        isAsk ? 'border-warning-border bg-warning-soft' : 'border-border/80 bg-card/60',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          {isAsk ? (
            <WarningCircle size={13} className="shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <ConnectedAgentAvatar id={wakeup.events[0]?.from ?? messageId} size={28} animation="bounce" />
          )}
          <span>{isAsk ? 'Coordination ask' : 'Coordination wakeup'}</span>
          <Badge variant={isAsk ? 'secondary' : 'outline'} size="sm">
            {isAsk ? 'Reply needed' : 'Update'}
          </Badge>
        </div>
        {timeText !== '' ? <span className="text-ui-2xs text-muted-foreground">{timeText}</span> : null}
      </div>

      {wakeup.events.length > 0 ? (
        <ul className="mt-1.5 space-y-1 text-ui-xs text-foreground">
          {wakeup.events.map((event, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed wakeup events are static per message
            <li key={index} className="flex min-w-0 items-baseline gap-1.5">
              <span className="text-muted-foreground" aria-hidden="true">
                •
              </span>
              <span className="min-w-0 break-words">{event.text}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {wakeup.instructions !== undefined ? (
        <Collapsible open={showInstructions} onOpenChange={setShowInstructions} className="mt-1.5">
          <CollapsibleTrigger className="group/trig inline-flex items-center gap-1 text-ui-2xs text-muted-foreground hover:text-foreground">
            <CaretRight
              size={11}
              className="transition-transform group-data-[state=open]/trig:rotate-90"
              aria-hidden="true"
            />
            <span>Agent instructions</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 font-mono text-ui-2xs text-muted-foreground break-words">
            {wakeup.instructions}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );

  return (
    <DisplayTarget
      input={{
        id: `wakeup:${messageId}`,
        domain: 'coordination.message',
        kind: `wakeup.${wakeup.kind}`,
        surface: 'transcript',
        payload: wakeup,
        context: { compact: true },
      }}
      fallback={notice}
    />
  );
}
