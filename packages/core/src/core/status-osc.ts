/**
 * OSC 7501 status emission (ch. 9 §9.9).
 *
 * This is how our sessions show up correctly in herdr-core and any compatible
 * terminal **without anyone scraping a screen** — the whole point of agreeing on
 * a sequence instead of detecting agent brands from pixels.
 *
 * Pure formatter plus one write, so it is trivially testable.
 */
import type { AttentionKind } from '../contract/attention.ts';
import type { HarnessState } from '../contract/state.ts';
import type { CoreCtx } from './ctx.ts';

const ESC = '\u001b';
/** Our kind -> OSC 7501's vocabulary (ch. 9 §9.9 table). */
const KIND_MAP: Partial<Record<AttentionKind, string>> = {
  permission: 'permission',
  question: 'question',
  form: 'question',
  auth: 'auth',
  // plan / trust / limit carry no dedicated kind — `state=blocked` plus a msg.
};

export interface OscStatusInput {
  state: HarnessState;
  kind?: AttentionKind;
  agent?: string;
  /** Human-readable detail. Base64-encoded so it cannot break the sequence. */
  msg?: string;
  app?: string;
}

export function formatOscStatus(input: OscStatusInput): string | null {
  const fields: string[] = [];
  if (input.state === 'blocked') {
    fields.push('state=blocked');
    const kind = input.kind ? KIND_MAP[input.kind] : undefined;
    if (kind) fields.push(`kind=${kind}`);
  } else {
    fields.push(`state=${input.state}`);
  }
  fields.push(`app=${input.app ?? 'dirijen'}`);
  if (input.agent) fields.push(input.agent);
  if (input.msg) fields.push(`msg=${Buffer.from(input.msg, 'utf8').toString('base64')}`);

  const body = fields.join(':');
  // Reject anything that could terminate or nest the sequence early.
  if (body.includes(ESC) || body.includes('\u0007')) return null;
  return `${ESC}]7501;${body}${ESC}\\`;
}

export interface StatusEmitter {
  /** Emit for a session state, optionally with the pending attention kind. */
  emit(input: Omit<OscStatusInput, 'app'>): void;
}

export function createStatusEmitter(ctx: CoreCtx, enabled: boolean): StatusEmitter {
  return {
    emit(input) {
      if (!enabled) return;
      const line = formatOscStatus({ ...input, app: 'dirijen' });
      if (line) ctx.writeOut(line);
    },
  };
}
