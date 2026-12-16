/**
 * Pure translation between Pi `extension_ui_request` frames and Dirijen
 * `AttentionRequestDraft` / `AgentEvent[]` / `extension_ui_response`.
 */

import { str } from '@dirijen/adapter-utils';
import type { AgentEvent, AttentionOutcome, AttentionRequestDraft } from '@dirijen/protocol/adapter';

const CONFIRM_OPTIONS = [
  { id: 'confirm', label: 'Confirm', kind: 'allow_once' as const, severity: 'normal' as const },
  { id: 'deny', label: 'Deny', kind: 'reject_once' as const, severity: 'dangerous' as const },
];

interface UiMethodHandler {
  draft: (id: string, method: string, request: Record<string, unknown>) => AttentionRequestDraft;
  respond: (id: string, outcome: AttentionOutcome) => Record<string, unknown>;
}

const textInputHandler: UiMethodHandler = {
  draft: (id, method, request) => {
    const title = str(request['title']) ?? 'Input required';
    const header = str(request['placeholder']) ?? str(request['prefill']);
    return {
      kind: 'question',
      behaviour: 'blocking',
      title,
      questions: [
        {
          id: 'text',
          prompt: title,
          ...(header ? { header } : {}),
        },
      ],
      canDefer: false,
      native: { id, method },
    };
  },
  respond: (id, outcome) => {
    if (outcome.type === 'answers') {
      const raw = outcome.values['text'] ?? Object.values(outcome.values)[0];
      const value = Array.isArray(raw) ? raw.join('\n') : raw;
      if (typeof value === 'string') {
        return { type: 'extension_ui_response', id, value };
      }
    }
    if (outcome.type === 'selected') {
      return { type: 'extension_ui_response', id, value: outcome.optionId };
    }
    return { type: 'extension_ui_response', id, cancelled: true };
  },
};

const UI_METHOD_HANDLERS: Readonly<Record<string, UiMethodHandler>> = {
  confirm: {
    draft: (id, method, request) => {
      const title = str(request['title']) ?? 'Confirm action';
      const detail = str(request['message']);
      return {
        kind: 'permission',
        behaviour: 'blocking',
        title,
        ...(detail ? { detail } : {}),
        options: CONFIRM_OPTIONS,
        canDefer: false,
        native: { id, method },
      };
    },
    respond: (id, outcome) => {
      if (outcome.type === 'approved') {
        return { type: 'extension_ui_response', id, confirmed: true };
      }
      if (outcome.type === 'selected') {
        return { type: 'extension_ui_response', id, confirmed: outcome.optionId === 'confirm' };
      }
      if (outcome.type === 'rejected') {
        return { type: 'extension_ui_response', id, confirmed: false };
      }
      return { type: 'extension_ui_response', id, cancelled: true };
    },
  },

  select: {
    draft: (id, method, request) => {
      const title = str(request['title']) ?? 'Select an option';
      const rawOptions = Array.isArray(request['options']) ? request['options'] : [];
      const options = rawOptions.filter((opt): opt is string => typeof opt === 'string');
      return {
        kind: 'question',
        behaviour: 'blocking',
        title,
        questions: [
          {
            id: 'choice',
            prompt: title,
            options: options.map((opt) => ({ id: opt, label: opt })),
          },
        ],
        canDefer: false,
        native: { id, method },
      };
    },
    respond: (id, outcome) => {
      if (outcome.type === 'selected') {
        return { type: 'extension_ui_response', id, value: outcome.optionId };
      }
      if (outcome.type === 'answers') {
        const raw = outcome.values['choice'] ?? Object.values(outcome.values)[0];
        const value = Array.isArray(raw) ? raw[0] : raw;
        if (typeof value === 'string') {
          return { type: 'extension_ui_response', id, value };
        }
      }
      return { type: 'extension_ui_response', id, cancelled: true };
    },
  },

  input: textInputHandler,
  editor: textInputHandler,
};

const UI_NOTICE_HANDLERS: Readonly<Record<string, (request: Record<string, unknown>) => AgentEvent[]>> = {
  notify: (request) => {
    const message = str(request['message']);
    if (!message) return [];
    const notifyType = str(request['notifyType']);
    const level = notifyType === 'warning' || notifyType === 'error' ? 'warning' : 'info';
    return [{ type: 'notice', level, message }];
  },
  setTitle: (request) => {
    const title = str(request['title']);
    return title ? [{ type: 'session.info', title }] : [];
  },
};

/** Map a blocking `extension_ui_request` into an `AttentionRequestDraft`, or `null` if fire-and-forget. */
export function uiRequestDraft(request: Record<string, unknown>): AttentionRequestDraft | null {
  const id = str(request['id']);
  const method = str(request['method']);
  if (!id || !method) return null;
  const handler = Object.hasOwn(UI_METHOD_HANDLERS, method) ? UI_METHOD_HANDLERS[method] : undefined;
  return handler ? handler.draft(id, method, request) : null;
}

/** Map a fire-and-forget `extension_ui_request` into non-blocking `AgentEvent[]`. */
export function uiNoticeEvents(request: Record<string, unknown>): AgentEvent[] {
  const method = str(request['method']);
  const handler =
    method && Object.hasOwn(UI_NOTICE_HANDLERS, method) ? UI_NOTICE_HANDLERS[method] : undefined;
  return handler ? handler(request) : [];
}

/** Convert a Dirijen `AttentionOutcome` back into a Pi `extension_ui_response`. */
export function uiResponseFor(
  request: Record<string, unknown>,
  outcome: AttentionOutcome,
): Record<string, unknown> {
  const id = str(request['id']) ?? '';
  const method = str(request['method']) ?? '';
  const handler = Object.hasOwn(UI_METHOD_HANDLERS, method) ? UI_METHOD_HANDLERS[method] : undefined;
  return handler ? handler.respond(id, outcome) : { type: 'extension_ui_response', id, cancelled: true };
}
