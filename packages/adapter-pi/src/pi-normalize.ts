/**
 * Pi transcript normalization shared by native history and projected events:
 * text/noise cleanup, internal tool hints, media placeholders and line prefixes.
 */

import {
  normalizeTranscriptEvent,
  normalizeTranscriptText,
  normalizeTranscriptToolOutput,
  normalizeTranscriptUserText,
  sanitizeTranscriptMedia,
  withNormalizedTranscriptEvents,
} from '@dirijen/harness-kit/normalize';
import type { AgentAdapter, AgentEvent } from '@dirijen/protocol/adapter';
import { isRecord } from '@dirijen/protocol/adapter';

const INTERNAL_TOOLS = new Set(['update_plan', 'todo_write', 'todowrite', 'tool_search', 'toolsearch']);

export function isInternalPiTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name.trim().toLowerCase());
}

export function normalizePiUserText(text: string): string | undefined {
  return normalizeTranscriptUserText(text);
}

export function normalizePiAssistantText(text: string): string {
  return normalizeTranscriptText(text);
}

const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'file_read', 'view_file']);

function isReadPiTool(name: string | undefined): boolean {
  return name !== undefined && READ_TOOLS.has(name.trim().toLowerCase());
}

export function normalizePiToolOutput(text: string, toolName?: string): string {
  return isReadPiTool(toolName) ? normalizeTranscriptToolOutput(text) : normalizeTranscriptText(text);
}

export function sanitizePiValue(value: unknown): unknown {
  return sanitizeTranscriptMedia(value);
}

export function piMediaPlaceholder(part: unknown): string | undefined {
  if (!isRecord(part)) return undefined;
  const type = typeof part['type'] === 'string' ? part['type'].toLowerCase() : '';
  switch (type) {
    case 'image':
    case 'input_image':
    case 'image_url':
    case 'input_file':
    case 'document':
    case 'file': {
      const sanitized = sanitizeTranscriptMedia(part);
      if (typeof sanitized === 'string') return sanitized;
      return type === 'image' || type === 'input_image' || type === 'image_url' ? '[image]' : '[document]';
    }
    default:
      return undefined;
  }
}

function normalizePiResultValue(value: unknown, toolName?: string): unknown {
  if (typeof value === 'string') return normalizePiToolOutput(value, toolName);
  const cleaned = sanitizeTranscriptMedia(value);
  if (!isRecord(cleaned)) return cleaned;
  const output = cleaned['output'];
  return typeof output === 'string'
    ? { ...cleaned, output: normalizePiToolOutput(output, toolName) }
    : cleaned;
}

export function normalizePiEvent(event: AgentEvent): AgentEvent {
  const base = normalizeTranscriptEvent(event);
  if (base.type === 'tool.result' && base.result !== undefined) {
    return { ...base, result: normalizePiResultValue(base.result, base.name ?? base.title) };
  }
  if (base.type === 'tool.progress') {
    return { ...base, output: normalizeTranscriptText(base.output) };
  }
  if (base.type === 'tool.call' && isInternalPiTool(base.name)) {
    return {
      ...base,
      kind: 'think',
      ...(base.activity === undefined
        ? {}
        : { activity: { ...base.activity, operation: 'plan', label: base.activity.label ?? 'Plan' } }),
    };
  }
  return base;
}

export function withPiNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizePiEvent);
}
