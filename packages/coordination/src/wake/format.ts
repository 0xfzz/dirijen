/**
 * Wake prompt formatting shared by the parent-wake scheduler and direct message
 * wakes: structured `coordination_wakeup` blocks naming message ids, options and
 * the reply command, so a recipient can always act on a repeated delivery.
 */

import { createDirijenBlockPrompt, type DirijenBlockAttributes } from '@dirijen/protocol/prompt-block';
import type { CoordStore } from '../store.ts';
import type { CoordMessage, Participant, ParticipantId } from '../types.ts';

export const DEFAULT_MAX_SUMMARY_CHARS = 240;

export interface WakeItem {
  readonly line: string;
  readonly attributes?: DirijenBlockAttributes | undefined;
  readonly eventSeq?: number;
  readonly message?: CoordMessage | undefined;
  readonly stillRelevant?: () => boolean;
}

/** A question or escalation: the recipient owes a reply. */
export function isAskMessage(message: CoordMessage | undefined): boolean {
  return message !== undefined && (message.kind === 'question' || message.kind === 'escalation');
}

export function oneLine(text: string, maxChars = DEFAULT_MAX_SUMMARY_CHARS): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, Math.max(0, maxChars - 1))}…` : collapsed;
}

/** `name (role)`, or the name alone when the role only repeats it. */
export function participantHeading(name: string, role: string): string {
  return name === role ? name : `${name} (${role})`;
}

export function sanitizeTagBody(text: string): string {
  return text.replace(/<\//g, '&lt;/');
}

interface OptionPair {
  readonly id: string;
  readonly label: string;
}

function messageOptions(message: CoordMessage): OptionPair[] {
  const pairs: OptionPair[] = [];
  for (const raw of message.options ?? []) {
    const colon = raw.indexOf(':');
    if (colon > 0) {
      pairs.push({ id: raw.slice(0, colon).trim(), label: raw.slice(colon + 1).trim() });
    } else {
      pairs.push({ id: raw.trim(), label: raw.trim() });
    }
  }
  if (pairs.length > 0) return pairs;
  const metaIds = message.meta?.['optionIds'];
  if (Array.isArray(metaIds)) {
    for (const item of metaIds) {
      if (typeof item === 'string' && item.trim() !== '') {
        pairs.push({ id: item.trim(), label: item.trim() });
      }
    }
  }
  return pairs;
}

function optionsSummary(message: CoordMessage): string | undefined {
  const pairs = messageOptions(message);
  if (pairs.length === 0) return undefined;
  return pairs.map((pair) => (pair.id === pair.label ? pair.id : `${pair.id} (${pair.label})`)).join(', ');
}

function senderLabelFor(message: CoordMessage, store: CoordStore): string {
  const sender = store.getParticipantByAddress(message.from);
  return sender?.name?.trim() || sender?.role || message.from;
}

function isDelegatedAllowed(message: CoordMessage): boolean {
  return message.meta?.['delegatedAllowed'] !== false;
}

function attentionKindFor(message: CoordMessage): string | undefined {
  const value = message.meta?.['attentionKind'];
  return typeof value === 'string' ? value : undefined;
}

export function messageEventAttributes(message: CoordMessage, store: CoordStore): DirijenBlockAttributes {
  const attributes: Record<string, string | boolean | undefined> = {
    kind: message.kind,
    'message-id': message.id,
    from: senderLabelFor(message, store),
  };
  if (message.kind === 'escalation') {
    const attentionKind = attentionKindFor(message);
    if (attentionKind !== undefined) attributes['attention-kind'] = attentionKind;
    attributes['delegated-allowed'] = isDelegatedAllowed(message);
  }
  return attributes;
}

export function messageEventBody(
  message: CoordMessage,
  store: CoordStore,
  maxSummaryChars = DEFAULT_MAX_SUMMARY_CHARS,
): string {
  const sender = senderLabelFor(message, store);
  const base = `${message.kind} ${message.id} from ${sender}: ${oneLine(message.body, maxSummaryChars)}`;
  const opts = optionsSummary(message);
  return opts !== undefined ? `${base}\nOptions: ${opts}` : base;
}

function guidanceForMessage(message: CoordMessage, target: Participant): string {
  const pairs = messageOptions(message);
  const optionIds = pairs.map((pair) => pair.id);
  const optionsHint = optionIds.length > 0 ? ` (valid options: ${optionIds.join(' | ')})` : '';
  if (message.kind === 'escalation') {
    const attentionKind = attentionKindFor(message);
    if (attentionKind === 'question') {
      const optionMcp = optionIds.length > 0 ? ` (or \`option: "<one of: ${optionIds.join(' | ')}>"\`)` : '';
      const optionPart = optionIds.length > 0 ? ` (or \`--option <one of: ${optionIds.join(' | ')}>\`)` : '';
      return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`${optionMcp}, or inspect the question first if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`${optionPart}.`;
    }
    if (!isDelegatedAllowed(message) && target.role !== 'coordinator') {
      return `- Escalation ${message.id} requires coordinator or human approval; you cannot approve it directly. Wait for human approval or escalate to the coordinator. Do not attempt to reply to this escalation directly.`;
    }
    if (optionIds.length > 0) {
      return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", option:"<optionId>"})\`${optionsHint}, for example \`agent_reply({messageId:"${message.id}", option:"${optionIds[0]}"})\`. Inspect the request first or ask the user if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --option <optionId>\`${optionsHint}, for example \`dirijen agent reply ${message.id} --option ${optionIds[0]}\`.`;
    }
    return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`, or inspect the request and ask the user if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`.`;
  }
  const optionMcp = optionIds.length > 0 ? `, or \`option: "<one of: ${optionIds.join(' | ')}>"\`` : '';
  const optionPart = optionIds.length > 0 ? `, or \`--option <one of: ${optionIds.join(' | ')}>\`` : '';
  return `- Question ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`${optionMcp}. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`${optionPart}.`;
}

/**
 * The status call and its CLI form. `runId` names a run the recipient opened but does not
 * sit in, which an unscoped read would miss.
 */
function statusCalls(runId: ParticipantId | undefined): { readonly mcp: string; readonly cli: string } {
  if (runId === undefined) return { mcp: 'agent_status({})', cli: 'dirijen agent status --json' };
  return { mcp: `agent_status({rootId:"${runId}"})`, cli: `dirijen agent status --root ${runId} --json` };
}

function askInstructions(items: readonly WakeItem[], target: Participant, runId?: ParticipantId): string {
  const status = statusCalls(runId);
  const inbox =
    runId === undefined
      ? 'agent_inbox({status:["pending"]})'
      : `agent_inbox({to:"agent:${runId}", status:["pending"]})`;
  const lines = [
    `Call \`${status.mcp}\` and \`${inbox}\`, answer every pending question/escalation with \`agent_reply({messageId, option?, answer?})\` (\`option\` for escalations, \`answer\` for questions), then finish your turn if nothing else is pending; you will be woken again on the next ask or settlement. Do not use sleep. CLI fallback: \`${status.cli}\`, \`dirijen agent inbox --unread --json\`, \`dirijen agent reply <messageId>\` (\`--option <id>\` for escalations, \`--answer "<text>"\` for questions).`,
  ];
  for (const item of items) {
    if (item.message !== undefined && isAskMessage(item.message)) {
      lines.push(guidanceForMessage(item.message, target));
    }
  }
  return lines.join('\n');
}

export function buildAskPrompt(
  items: readonly WakeItem[],
  target: Participant,
  runId?: ParticipantId,
): string {
  const block = createDirijenBlockPrompt('coordination_wakeup', {
    note: 'Pending coordination request(s) require your reply.',
    attributes: { kind: 'ask' },
    indent: '  ',
  });
  for (const item of items) {
    block.custom('event', {
      ...(item.attributes !== undefined ? { attributes: item.attributes } : {}),
      body: sanitizeTagBody(item.line.replace(/^- /, '')),
    });
  }
  block.custom('instructions', { body: askInstructions(items, target, runId) });
  return block.render();
}

/**
 * Build a complete structured ask prompt for a single coordination question or
 * escalation. Shared by debounced parent wakeups and direct message wakes so
 * the recipient always receives the message id, options, and reply command.
 */
export function buildCoordMessageWakePrompt(
  message: CoordMessage,
  target: Participant,
  store: CoordStore,
): string {
  const item: WakeItem = {
    line: messageEventBody(message, store),
    attributes: messageEventAttributes(message, store),
    message,
  };
  return buildAskPrompt([item], target);
}

export function hasActiveChildren(store: CoordStore, participant: Participant): boolean {
  return store
    .listParticipants({ parentId: participant.id })
    .some(
      (child) =>
        child.state === 'queued' ||
        child.state === 'running' ||
        child.state === 'waiting' ||
        child.state === 'blocked',
    );
}

export function suppressesAskGuidance(store: CoordStore, target: Participant): boolean {
  if (target.state === 'cancelled' || target.state === 'failed') return true;
  if (
    target.role !== 'coordinator' &&
    target.reportSource === 'explicit_cli' &&
    !hasActiveChildren(store, target)
  ) {
    return true;
  }
  return false;
}

const ANSWER_GUIDANCE =
  'The answer(s) above resolve your open question(s). Continue your task using them; call `agent_status({})` if you need more context, then finish your turn. CLI fallback: `dirijen agent status --json`.';
function lifecycleGuidance(runId: ParticipantId | undefined): string {
  const status = statusCalls(runId);
  return `Call \`${status.mcp}\`; inspect reports/diffs with \`agent_diff\` and integrate or report as needed, then finish your turn. CLI fallback: \`${status.cli}\`.`;
}

/** Digest for wakes that carry no question to answer: lifecycle updates and answers. */
export function buildLifecyclePrompt(items: readonly WakeItem[], runId?: ParticipantId): string {
  const hasAnswer = items.some((item) => item.message?.kind === 'answer');
  const block = createDirijenBlockPrompt('coordination_wakeup', {
    note: hasAnswer ? 'Answer(s) to your coordination question(s).' : 'Coordination participant update.',
    attributes: { kind: hasAnswer ? 'answer' : 'lifecycle' },
    indent: '  ',
  });
  for (const item of items) {
    block.custom('event', {
      ...(item.attributes !== undefined ? { attributes: item.attributes } : {}),
      body: sanitizeTagBody(item.line.replace(/^- /, '')),
    });
  }
  block.custom('instructions', { body: hasAnswer ? ANSWER_GUIDANCE : lifecycleGuidance(runId) });
  return block.render();
}

/** Plain text for an instruction, identical to what a direct send has always produced. */
export function instructionPrompt(message: CoordMessage): string {
  return `[message from ${message.from}] ${message.body}`;
}

/**
 * Rebuild a wake item from a stored message, so a wake that was pending when the
 * host stopped can be sent again without any in-memory state.
 */
export function wakeItemFromMessage(
  message: CoordMessage,
  store: CoordStore,
  maxSummaryChars = DEFAULT_MAX_SUMMARY_CHARS,
): WakeItem {
  const eventSeq = typeof message.meta?.['eventSeq'] === 'number' ? message.meta['eventSeq'] : undefined;
  const seqPart = eventSeq !== undefined ? { eventSeq } : {};
  if (isAskMessage(message)) {
    return {
      line: messageEventBody(message, store, maxSummaryChars),
      attributes: messageEventAttributes(message, store),
      message,
      ...seqPart,
      stillRelevant: () => {
        const current = store.getMessage(message.id);
        return current !== null && (current.status === 'pending' || current.status === 'delivered');
      },
    };
  }
  const sender = store.getParticipantByAddress(message.from);
  const label = sender?.name?.trim() || sender?.role || message.from;
  if (message.kind === 'answer') {
    return {
      line: `answer ${message.id} from ${label}: ${oneLine(message.body, maxSummaryChars)}`,
      attributes: {
        kind: 'answer',
        'message-id': message.id,
        from: label,
        ...(message.replyToId !== undefined ? { 'reply-to': message.replyToId } : {}),
      },
      message,
      ...seqPart,
    };
  }
  const lifecycle = message.meta?.['lifecycle'] === true;
  const line =
    lifecycle || sender === null
      ? oneLine(message.body, maxSummaryChars)
      : `- ${participantHeading(label, sender.role)} ${sender.state}: ${oneLine(message.body, maxSummaryChars)}`;
  return { line, attributes: { kind: 'lifecycle' }, message, ...seqPart };
}
