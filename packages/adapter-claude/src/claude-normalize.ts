/**
 * Claude transcript/tool-output normalization for projected events: text
 * cleanup, Read-style line prefixes, XML-noise removal and media placeholders.
 */
import {
  normalizeTranscriptEvent,
  normalizeTranscriptText,
  normalizeTranscriptToolOutput,
  sanitizeTranscriptMedia,
  withNormalizedTranscriptEvents,
} from '@dirijen/harness-kit/normalize';
import type { AgentAdapter, AgentEvent } from '@dirijen/protocol/adapter';

function isReadEvent(event: Extract<AgentEvent, { type: 'tool.result' }>): boolean {
  const name = (event.name ?? event.title ?? '').trim().toLowerCase();
  return name === 'read' || name.endsWith('/read') || name.includes('read_file');
}

export function normalizeClaudeEvent(event: AgentEvent): AgentEvent {
  const base = normalizeTranscriptEvent(event);
  if (base.type === 'tool.result') {
    if (typeof base.result === 'string') {
      return {
        ...base,
        result: isReadEvent(base)
          ? normalizeTranscriptToolOutput(base.result)
          : normalizeTranscriptText(base.result),
      };
    }
    if (base.result !== undefined) {
      return { ...base, result: sanitizeTranscriptMedia(base.result) };
    }
  }
  return base;
}

export function withClaudeNormalization(adapter: AgentAdapter): AgentAdapter {
  return withNormalizedTranscriptEvents(adapter, normalizeClaudeEvent);
}
