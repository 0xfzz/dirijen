/**
 * Transcript line for `<dirijen_coordination_wakeup>` (and legacy
 * `[coordination wakeup]`) system-injected digests: who did what, on one quiet
 * row like a tool group, instead of a right-aligned user bubble.
 */

import { Collapsible, CollapsibleContent, CollapsibleTrigger, defineSurface } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ArrowBendDownRight, CaretRight, Check, Question, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';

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

type WakeupTone = 'done' | 'failed' | 'attention' | 'update';

export interface WakeupHeadline {
  /** The participant the event is about, when the line names one. */
  readonly who: string | null;
  readonly verb: string;
  readonly detail: string;
  readonly tone: WakeupTone;
}

const STATE_WORDS: Readonly<Record<string, { readonly verb: string; readonly tone: WakeupTone }>> = {
  completed: { verb: 'finished', tone: 'done' },
  succeeded: { verb: 'finished', tone: 'done' },
  failed: { verb: 'failed', tone: 'failed' },
  cancelled: { verb: 'was cancelled', tone: 'failed' },
  blocked: { verb: 'is blocked', tone: 'attention' },
  waiting: { verb: 'is waiting', tone: 'update' },
  running: { verb: 'is running', tone: 'update' },
  idle: { verb: 'is idle', tone: 'update' },
};

const MESSAGE_WORDS: Readonly<Record<string, { readonly verb: string; readonly tone: WakeupTone }>> = {
  question: { verb: 'asks', tone: 'attention' },
  escalation: { verb: 'needs approval', tone: 'attention' },
  answer: { verb: 'answered', tone: 'update' },
};

/** `question msg_1 from worker: body`, as the host writes a message event. */
const MESSAGE_LINE = /^([a-z]+) msg_\S+ from (.+?): ([\s\S]*)$/;
/** `name (role) completed: summary`, as the host writes a lifecycle event. */
const STATE_LINE = /^(.+?)(?: \([^)]*\))? ([a-z]+): ([\s\S]*)$/;

/** Split an event line into who, what and the rest; an unknown shape is shown whole. */
export function wakeupHeadline(text: string): WakeupHeadline {
  const message = MESSAGE_LINE.exec(text);
  const messageWord = MESSAGE_WORDS[message?.[1] ?? ''];
  if (message !== null && messageWord !== undefined) {
    return { who: message[2] ?? null, ...messageWord, detail: message[3] ?? '' };
  }
  const state = STATE_LINE.exec(text);
  const stateWord = STATE_WORDS[state?.[2] ?? ''];
  if (state !== null && stateWord !== undefined) {
    return { who: state[1] ?? null, ...stateWord, detail: state[3] ?? '' };
  }
  return { who: null, verb: '', detail: text, tone: 'update' };
}

function ToneMark({ tone }: { readonly tone: WakeupTone }) {
  if (tone === 'done') return <Check size={13} className="shrink-0 text-positive" aria-label="Finished" />;
  if (tone === 'failed') return <X size={13} className="shrink-0 text-destructive" aria-label="Failed" />;
  if (tone === 'attention')
    return <Question size={13} className="shrink-0 text-warning" aria-label="Needs attention" />;
  return <ArrowBendDownRight size={13} className="shrink-0" aria-label="Update" />;
}

/** The collapsed row: one event in words, or how many there are. */
function WakeupSummary({ wakeup }: { readonly wakeup: ParsedCoordinationWakeup }) {
  const first = wakeup.events[0];
  if (first === undefined || wakeup.events.length > 1) {
    const tone = wakeup.kind === 'ask' ? 'attention' : 'update';
    return (
      <>
        <ToneMark tone={tone} />
        <span className="min-w-0 truncate">
          {wakeup.events.length === 0 ? 'Agent update' : `${wakeup.events.length} agent updates`}
        </span>
      </>
    );
  }
  const { who, verb, detail, tone } = wakeupHeadline(first.text);
  return (
    <>
      <ToneMark tone={tone} />
      {who === null ? null : <span className="max-w-2/5 shrink-0 truncate text-foreground">{who}</span>}
      {verb === '' ? null : <span className="shrink-0">{verb}</span>}
      <span className="min-w-0 truncate text-subtle-foreground">{detail}</span>
    </>
  );
}

export const CoordinationWakeupNotice = defineSurface('agents.wakeupNotice', CoordinationWakeupNoticeView);

function CoordinationWakeupNoticeView({
  messageId,
  wakeup,
  at,
}: {
  readonly messageId: string;
  readonly wakeup: ParsedCoordinationWakeup;
  readonly at?: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const timeText = at !== undefined && at > 0 ? formatRelativeTime(at) : '';

  const notice = (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-slot="coordination-wakeup-notice"
      data-ui="coordination-wakeup-notice"
      data-kind={wakeup.kind}
      className="w-full min-w-0"
    >
      <CollapsibleTrigger className="group/trig flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-ui-sm text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground touch-or-compact:min-h-11">
        <WakeupSummary wakeup={wakeup} />
        <CaretRight
          size={12}
          className="shrink-0 opacity-60 transition-transform group-data-[state=open]/trig:rotate-90"
          aria-hidden="true"
        />
        {timeText === '' ? null : <span className="shrink-0 text-ui-xs">{timeText}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 ml-2 space-y-2 border-l border-border py-0.5 pl-3 text-ui-sm">
        {wakeup.events.map((event, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed wakeup events are static per message
          <p key={index} className="m-0 min-w-0 whitespace-pre-line break-words text-foreground">
            {event.text}
          </p>
        ))}
        {wakeup.instructions === undefined ? null : (
          <div className="min-w-0 type-caption text-muted-foreground">
            <p className="m-0">Sent to the agent</p>
            <p className="m-0 break-words">{wakeup.instructions}</p>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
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
