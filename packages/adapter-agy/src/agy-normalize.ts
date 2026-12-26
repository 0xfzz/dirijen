/**
 * Harness-local transcript normalization for agy history and projected events.
 * Keeps pure text/tool normalization in one place so both paths agree.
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

function isReadAgyTool(name: string | undefined): boolean {
  return name !== undefined && READ_TOOLS.has(name.trim().toLowerCase());
}

export function isInternalAgyTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name.trim().toLowerCase());
}

export function normalizeAgyToolOutput(text: string, toolName?: string): string {
  return isReadAgyTool(toolName) ? normalizeTranscriptToolOutput(text) : normalizeTranscriptText(text);
}

export function sanitizeAgyValue(value: unknown): unknown {
  return sanitizeTranscriptMedia(value);
}

export function normalizeAgyEvent(event: AgentEvent): AgentEvent {
  const base = normalizeTranscriptEvent(event);
  if (base.type === 'tool.result') {
    const name = base.name ?? base.title;
    if (typeof base.result === 'string') {
      return { ...base, result: normalizeAgyToolOutput(base.result, name) };
    }
    if (isRecord(base.result) && typeof base.result['output'] === 'string') {
      return {
        ...base,
        result: { ...base.result, output: normalizeAgyToolOutput(base.result['output'], name) },
      };
    }
  }
  if (base.type === 'tool.call' && isInternalAgyTool(base.name)) {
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

export function withAgyNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizeAgyEvent);
}
