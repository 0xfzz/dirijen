/**
 * Pure search-index helpers for the core SQLite store: index version, item
 * extraction, and excerpt formatting.
 */

import type { StreamItem } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';

/** Bumped when index extraction/columns change; a mismatch triggers one rebuild. */
export const SEARCH_INDEX_VERSION = 2;

/**
 * The searchable text one log item contributes, or `null` when it carries
 * none: user prompts verbatim, a completed turn's reported text, adapter
 * errors, and a session title the adapter chose. Everything else (deltas,
 * tool frames, usage) is transcript material, not recall material.
 */
export const indexEntryText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

/**
 * The searchable text one log item contributes, or `null` when it carries
 * none. Covers prompts, streamed assistant/thinking text, tool calls and
 * results, diffs, errors, compaction markers, titles, and the legacy
 * completed-turn text field.
 */
export const extractIndexText = (
  item: StreamItem,
): { text: string; role: string; blockType?: string } | null => {
  if (!item.sessionId || !isRecord(item.event)) return null;
  const event = item.event;
  if (item.stream === 'runtime' && event.type === 'prompt.submitted') {
    return typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'user', blockType: 'text' }
      : null;
  }
  if (item.stream === 'runtime') return null;
  if (event.type === 'text.delta') {
    return typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'assistant', blockType: 'text' }
      : null;
  }
  if (event.type === 'thinking.delta') {
    return typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'assistant', blockType: 'thinking' }
      : null;
  }
  if (event.type === 'tool.call') {
    const parts = [
      typeof event.name === 'string' ? event.name : '',
      typeof event.title === 'string' ? event.title : '',
      event.locations !== undefined ? indexEntryText(event.locations) : '',
      event.input !== undefined ? indexEntryText(event.input) : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'tool_call' } : null;
  }
  if (event.type === 'tool.result') {
    const parts = [
      typeof event.name === 'string' ? event.name : '',
      typeof event.status === 'string' ? event.status : '',
      event.result !== undefined ? indexEntryText(event.result) : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'tool_result' } : null;
  }
  if (event.type === 'diff') {
    const parts = [
      typeof event.path === 'string' ? event.path : '',
      typeof event.change === 'string' ? event.change : '',
      typeof event.unified === 'string' ? event.unified : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'diff' } : null;
  }
  if (event.type === 'turn.completed') {
    const eventRecord: Record<string, unknown> | undefined = isRecord(event) ? event : undefined;
    const text = eventRecord?.['text'];
    return typeof text === 'string' && text !== '' ? { text, role: 'assistant', blockType: 'text' } : null;
  }
  if (event.type === 'error') {
    return typeof event.message === 'string' && event.message !== ''
      ? { text: event.message, role: 'assistant', blockType: 'error' }
      : null;
  }
  if (event.type === 'compaction') {
    return typeof event.status === 'string'
      ? { text: `[compaction: ${event.status}]`, role: 'system', blockType: 'compaction' }
      : null;
  }
  if (event.type === 'session.info') {
    return typeof event.title === 'string' && event.title !== ''
      ? { text: event.title, role: 'session', blockType: 'session' }
      : null;
  }
  return null;
};

/** One search excerpt: ±80 chars around the first term hit, whitespace collapsed, capped. */
export const excerpt = (body: string, terms: readonly string[]): string => {
  const lower = body.toLowerCase();
  let index = -1;
  let termLength = 0;
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase());
    if (found >= 0 && (index === -1 || found < index)) {
      index = found;
      termLength = term.length;
    }
  }
  const centre = Math.max(index, 0);
  const start = Math.max(0, centre - 80);
  const end = Math.min(body.length, centre + termLength + 80);
  let snippet = body.slice(start, end).replace(/\s+/g, ' ').trim();
  if (snippet.length > 220) snippet = snippet.slice(0, 220);
  if (start > 0) snippet = `…${snippet}`;
  if (end < body.length) snippet = `${snippet}…`;
  return snippet;
};
