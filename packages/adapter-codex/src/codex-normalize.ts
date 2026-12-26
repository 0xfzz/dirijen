/**
 * Codex transcript normalization shared by native history and projected events:
 * text/noise cleanup, pure-markup user hiding, internal tool hints, Read-style
 * line prefixes, and inline base64/media placeholders.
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

const INTERNAL_TOOLS = new Set([
  'update_plan',
  'plan',
  'todo_write',
  'todowrite',
  'tool_search',
  'toolsearch',
]);

const MEDIA_PART_TYPES = new Set(['image', 'input_image', 'image_url', 'document', 'input_file', 'file']);

export function isInternalCodexTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name.trim().toLowerCase());
}

export function normalizeCodexUserText(text: string): string | undefined {
  return normalizeTranscriptUserText(text);
}

export function normalizeCodexAssistantText(text: string): string {
  return normalizeTranscriptText(text);
}

const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'file_read', 'view_file']);

function isReadCodexTool(name: string | undefined): boolean {
  return name !== undefined && READ_TOOLS.has(name.trim().toLowerCase());
}

export function normalizeCodexToolOutput(text: string, toolName?: string): string {
  return isReadCodexTool(toolName) ? normalizeTranscriptToolOutput(text) : normalizeTranscriptText(text);
}

export function sanitizeCodexValue(value: unknown): unknown {
  return sanitizeTranscriptMedia(value);
}

/** Placeholder text for a native media content part, or undefined for non-media parts. */
export function codexMediaPlaceholder(part: unknown): string | undefined {
  if (!isRecord(part)) return undefined;
  const type = typeof part['type'] === 'string' ? part['type'].toLowerCase() : '';
  if (!MEDIA_PART_TYPES.has(type)) return undefined;
  const sanitized = sanitizeTranscriptMedia(part);
  if (typeof sanitized === 'string') return sanitized;
  return type.includes('image') || type === 'image_url' ? '[image]' : '[document]';
}

function normalizeResultValue(value: unknown, toolName?: string): unknown {
  if (typeof value === 'string') return normalizeCodexToolOutput(value, toolName);
  const sanitized = sanitizeTranscriptMedia(value);
  if (isRecord(sanitized) && typeof sanitized['output'] === 'string') {
    return { ...sanitized, output: normalizeCodexToolOutput(sanitized['output'], toolName) };
  }
  return sanitized;
}

/** Normalize one projected Codex event (raw result media/prefixes included). */
export function normalizeCodexEvent(event: AgentEvent): AgentEvent {
  const base = normalizeTranscriptEvent(event);
  if (base.type === 'tool.result' && base.result !== undefined) {
    return { ...base, result: normalizeResultValue(base.result, base.name ?? base.title) };
  }
  if (base.type === 'tool.progress') {
    return { ...base, output: normalizeTranscriptText(base.output) };
  }
  if (base.type === 'tool.call' && isInternalCodexTool(base.name)) {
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

export function withCodexNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizeCodexEvent);
}
