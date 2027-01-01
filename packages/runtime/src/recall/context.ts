/**
 * Trusted recall instructions and assembled untrusted session context block.
 */
import type { RecallScope } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol/prompt-block';
import { claimInstructionInjection } from '../recall-runtime-state.ts';
import { DEFAULT_REDACTOR, type Redactor } from '../redact.ts';
import {
  defaultRecallInstructionLines,
  hasHostRecallInstructions,
  hasHostRecallNotes,
  type RecallInstructions,
  renderRecallTemplate,
  resolveRecallInstructions,
} from './instructions.ts';
import { escapeUntrusted } from './query.ts';
import type { GatherResult } from './types.ts';

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function replaceRecalledSessionsNote(body: string, note: string): string {
  const open = `<dirijen_recalled_sessions note="${escapeAttribute(note)}">`;
  if (!body.startsWith('<dirijen_recalled_sessions')) return body;
  const close = body.indexOf('>');
  if (close === -1 || body[close - 1] === '/') return body;
  return `${open}${body.slice(close + 1)}`;
}

function trimmedTitle(value: string | undefined): string | undefined {
  return value !== undefined && value.trim() !== '' ? value : undefined;
}

export function capabilityInstructions(scope: RecallScope, instructions?: RecallInstructions): string {
  const resolved = resolveRecallInstructions(instructions);
  const block = createDirijenBlockPrompt('recall_instructions', { attributes: { scope } });
  const bodies =
    resolved.instructions !== undefined
      ? resolved.instructions.map((line) => renderRecallTemplate(line, resolved).replaceAll('{scope}', scope))
      : defaultRecallInstructionLines(scope, resolved);
  for (const body of bodies) {
    createDirijenCustomBlock(block, 'instruction', { body });
  }
  return block.render();
}

export function buildContext(
  gathered: GatherResult,
  redactor: Redactor = DEFAULT_REDACTOR,
  instructions?: RecallInstructions,
): string {
  const resolved = resolveRecallInstructions(instructions);
  const hasExplicit = gathered.references.some((item) => item.explicit === true);
  const note = hasExplicit ? resolved.notes.explicit : resolved.notes.general;
  const block = createDirijenBlockPrompt('recalled_sessions', { note });
  for (const item of gathered.references) {
    const date = new Date(item.reference.updatedAt).toISOString().slice(0, 10);
    const title = trimmedTitle(item.reference.title ?? item.session.title);
    const viewLabel = item.reference.view;
    const querySuffix =
      viewLabel === 'adaptive' || viewLabel === 'transposed'
        ? ` (query: ${escapeUntrusted(redactor.redact(gathered.query).text)})`
        : '';
    const lines: string[] = [];
    if (title !== undefined) lines.push(`title: ${escapeUntrusted(title)}`);
    if (item.explicit === true) lines.push('REFERENCED SESSION');
    lines.push(`${viewLabel}${querySuffix}:`);
    for (const line of item.markdown.split('\n')) {
      lines.push(line === '' ? '' : `  ${line}`);
    }
    const sessionAttrs: Record<string, string> = {
      id: item.reference.sessionId,
      adapter: item.reference.adapterId,
      date,
      cwd: item.session.cwd,
    };
    if (item.session.nativeId !== null) sessionAttrs['native'] = item.session.nativeId;
    createDirijenCustomBlock(block, 'session', {
      attributes: sessionAttrs,
      body: lines.join('\n'),
    });
  }
  return block.render();
}

export interface PrepareRecallContextInput {
  readonly sessionId: string;
  readonly scope: RecallScope;
  readonly body: string;
  readonly sent: Set<string>;
  readonly redactor?: Redactor;
  readonly instructions?: RecallInstructions;
}

/**
 * One path for recall-context wording and redaction: defaults use a single
 * ultra-slim note (full on turn 1, compact on turn 2+), host-supplied
 * instructions prepend their trusted block once per session, then the
 * complete block is redacted.
 */
export function prepareRecallContext(input: PrepareRecallContextInput): {
  readonly context: string;
  readonly redactionCount: number;
  readonly instructionsInjected: boolean;
} {
  const redactor = input.redactor ?? DEFAULT_REDACTOR;
  const resolved = resolveRecallInstructions(input.instructions);
  const injectInstructions = claimInstructionInjection(input.sent, input.sessionId);
  const hostInstructions = hasHostRecallInstructions(input.instructions);
  const customNotes = hasHostRecallNotes(input.instructions);
  const body =
    !injectInstructions && !customNotes
      ? replaceRecalledSessionsNote(input.body, resolved.notes.followUp)
      : input.body;
  const withInstructions =
    injectInstructions && hostInstructions
      ? `${capabilityInstructions(input.scope, input.instructions)}\n\n${body}`
      : body;
  const redacted = redactor.redact(withInstructions);
  return {
    context: redacted.text,
    redactionCount: redacted.count,
    instructionsInjected: injectInstructions,
  };
}
