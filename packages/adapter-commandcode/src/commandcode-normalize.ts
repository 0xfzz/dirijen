/**
 * Harness-local transcript normalization for Command Code history and projected
 * events: text cleanup, markup-only user hiding, internal tool hints, Read-style
 * line prefixes, and inline base64 placeholders.
 */
import {
  normalizeTranscriptEvent,
  normalizeTranscriptText,
  normalizeTranscriptToolOutput,
  sanitizeTranscriptMedia,
  withNormalizedTranscriptEvents,
} from '@dirijen/harness-kit/normalize';
import type { AgentAdapter, AgentEvent } from '@dirijen/protocol/adapter';
import { isRecord } from '@dirijen/protocol/adapter';

const INTERNAL_TOOLS = new Set(['todowrite', 'todo_write', 'toolsearch', 'tool_search', 'update_plan']);
const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'file_read', 'view_file']);

function isReadCommandCodeTool(name: string | undefined): boolean {
  return name !== undefined && READ_TOOLS.has(name.trim().toLowerCase());
}

export function isInternalCommandCodeTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name.trim().toLowerCase());
}

export function normalizeCommandCodeAssistantText(text: string): string {
  return normalizeTranscriptText(text);
}

export function normalizeCommandCodeToolOutput(text: string, toolName?: string): string {
  return isReadCommandCodeTool(toolName)
    ? normalizeTranscriptToolOutput(text)
    : normalizeTranscriptText(text);
}

export function sanitizeCommandCodeValue(value: unknown): unknown {
  return sanitizeTranscriptMedia(value);
}

export function normalizeCommandCodeEvent(event: AgentEvent): AgentEvent {
  const base = normalizeTranscriptEvent(event);
  if (base.type === 'tool.result') {
    const name = base.name ?? base.title;
    if (typeof base.result === 'string') {
      return { ...base, result: normalizeCommandCodeToolOutput(base.result, name) };
    }
    if (isRecord(base.result) && typeof base.result['output'] === 'string') {
      return {
        ...base,
        result: { ...base.result, output: normalizeCommandCodeToolOutput(base.result['output'], name) },
      };
    }
    if (base.result !== undefined) {
      return { ...base, result: sanitizeTranscriptMedia(base.result) };
    }
  }
  if (base.type === 'tool.call' && isInternalCommandCodeTool(base.name)) {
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

export function withCommandCodeNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizeCommandCodeEvent);
}
