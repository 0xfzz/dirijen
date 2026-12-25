/**
 * Trusted recall instructions and assembled untrusted session context block.
 */
import type { RecallScope } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol/prompt-block';
import { claimInstructionInjection } from '../recall-runtime-state.ts';
import { DEFAULT_REDACTOR, type Redactor } from '../redact.ts';
import {
  defaultRecallInstructionLines,
  type RecallInstructions,
  renderRecallTemplate,
  resolveRecallInstructions,
} from './instructions.ts';
import { escapeUntrusted } from './query.ts';
import type { GatherResult } from './types.ts';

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
    const title = item.reference.title ?? item.session.title ?? '(untitled)';
    const viewLabel = item.reference.view;
    const querySuffix =
      viewLabel === 'adaptive' || viewLabel === 'transposed'
        ? ` (query: ${escapeUntrusted(redactor.redact(gathered.query).text)})`
        : '';
    const lines = [
      `[session ${item.reference.sessionId} | ${escapeUntrusted(item.reference.adapterId)} | ${date} | cwd ${escapeUntrusted(item.session.cwd)}${item.session.nativeId !== null ? ` | native ${escapeUntrusted(item.session.nativeId)}` : ''}]`,
      `  title: ${escapeUntrusted(title)}`,
    ];
    if (item.explicit === true) {
      lines.push(
        '  REFERENCED SESSION: the user explicitly referenced this session in the prompt via @session mention; its title may appear in the user message. Answer from this block as that session.',
      );
    }
    lines.push(`  ${viewLabel} view${querySuffix} — pointers point to the full view:`);
    for (const line of item.markdown.split('\n')) {
      lines.push(line === '' ? '' : `    ${line}`);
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
 * One path for capability-instruction injection and redaction of recall
 * context: instructions are prepended once per session, then the complete
 * block is redacted.
 */
export function prepareRecallContext(input: PrepareRecallContextInput): {
  readonly context: string;
  readonly redactionCount: number;
  readonly instructionsInjected: boolean;
} {
  const redactor = input.redactor ?? DEFAULT_REDACTOR;
  const injectInstructions = claimInstructionInjection(input.sent, input.sessionId);
  const withInstructions = injectInstructions
    ? `${capabilityInstructions(input.scope, input.instructions)}\n\n${input.body}`
    : input.body;
  const redacted = redactor.redact(withInstructions);
  return {
    context: redacted.text,
    redactionCount: redacted.count,
    instructionsInjected: injectInstructions,
  };
}
