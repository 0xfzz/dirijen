/**
 * Harness-local transcript/tool-output normalization for OpenCode history and
 * projected events: XML-ish read envelopes, numbered-line prefixes, markup-only
 * user turns, internal tool hints, and inline base64 placeholders.
 */

import { isRecord } from '@dirijen/harness-kit';
import {
  isPureMarkupText,
  normalizeTranscriptEvent,
  normalizeTranscriptText,
  sanitizeTranscriptMedia,
  stripTranscriptLinePrefixes,
  withNormalizedTranscriptEvents,
} from '@dirijen/harness-kit/normalize';
import type { AgentAdapter, AgentEvent } from '@dirijen/protocol/adapter';

const INTERNAL_TOOL_NAMES = new Set(['todowrite', 'todo_write', 'toolsearch', 'tool_search']);

const READ_ENVELOPE_RE =
  /^\s*<path>[\s\S]*?<\/path>\s*<type>[\s\S]*?<\/type>\s*<content>\s*([\s\S]*?)\s*<\/content>\s*$/;

const READ_FOOTER_RE = /\n*\s*\(End of file(?:\s*-\s*total[^)]*)?\)\s*$/i;

export function isInternalOpencodeTool(name: string): boolean {
  return INTERNAL_TOOL_NAMES.has(name.trim().toLowerCase());
}

export function isOpencodeReadTool(name: string | undefined): boolean {
  return name !== undefined && (name.trim().toLowerCase() === 'read' || name.includes('read_file'));
}

/** Normalize text for opencode user turns while preserving whitespace-only inputs. */
export function normalizeOpencodeUserText(text: string): string | undefined {
  const normalized = normalizeTranscriptText(text);
  if (text.trim() === '') return normalized;
  if (normalized.trim() === '' || isPureMarkupText(normalized)) return undefined;
  return normalized;
}

function unwrapReadEnvelope(text: string): { text: string; unwrapped: boolean } {
  const match = READ_ENVELOPE_RE.exec(text);
  if (!match) return { text, unwrapped: false };
  const inner = (match[1] ?? '').replace(READ_FOOTER_RE, '');
  return { text: inner, unwrapped: true };
}

export function normalizeOpencodeToolOutput(text: string, toolName?: string): string {
  let out = normalizeTranscriptText(text);
  const unwrapped = unwrapReadEnvelope(out);
  out = unwrapped.text;
  if (unwrapped.unwrapped || isOpencodeReadTool(toolName)) {
    out = stripTranscriptLinePrefixes(out).replace(READ_FOOTER_RE, '');
  }
  return out;
}

export function normalizeOpencodeValue(value: unknown): unknown {
  return sanitizeTranscriptMedia(value);
}

export function opencodeMediaPlaceholder(part: unknown): string | undefined {
  if (!isRecord(part)) return undefined;
  const type = typeof part['type'] === 'string' ? part['type'].toLowerCase() : '';
  if (type !== 'image' && type !== 'file' && type !== 'document' && type !== 'attachment') return undefined;
  const sanitized = sanitizeTranscriptMedia(part);
  return typeof sanitized === 'string' ? sanitized : '[image]';
}

function normalizeOpencodeToolCall(event: Extract<AgentEvent, { type: 'tool.call' }>): AgentEvent {
  const base: AgentEvent = {
    ...event,
    ...(event.title === undefined ? {} : { title: normalizeTranscriptText(event.title) }),
    ...(event.input === undefined ? {} : { input: sanitizeTranscriptMedia(event.input) }),
  };
  if (!isInternalOpencodeTool(event.name)) return base;
  return {
    ...base,
    kind: 'think',
    ...(base.activity === undefined
      ? {}
      : { activity: { ...base.activity, operation: 'plan', label: base.activity.label ?? 'Plan' } }),
  };
}

/** Normalize one projected opencode event (tool result envelope + text cleanup). */
export function normalizeOpencodeEvent(event: AgentEvent): AgentEvent {
  if (event.type === 'text.delta' || event.type === 'thinking.delta') {
    const text = normalizeTranscriptText(event.text);
    return { ...event, text };
  }
  if (event.type === 'tool.result') {
    const name = event.name ?? event.title;
    const raw = event.result;
    if (typeof raw === 'string') {
      const result = normalizeOpencodeToolOutput(raw, name);
      return { ...event, result };
    }
    if (isRecord(raw) && typeof raw['output'] === 'string') {
      return {
        ...event,
        result: { ...raw, output: normalizeOpencodeToolOutput(raw['output'], name) },
      };
    }
    return { ...event, result: sanitizeTranscriptMedia(raw) };
  }
  if (event.type === 'tool.call') return normalizeOpencodeToolCall(event);
  if (event.type === 'tool.progress') {
    return { ...event, output: normalizeTranscriptText(event.output) };
  }
  return normalizeTranscriptEvent(event);
}

export function withOpencodeNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizeOpencodeEvent);
}
