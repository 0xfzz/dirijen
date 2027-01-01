/**
 * Pure search-index helpers for the core SQLite store: index version and
 * event -> searchable chunk extraction.
 *
 * Streamed text/thinking deltas are indexed (coalesced per contiguous run by
 * the store's search indexer); this module is the single event-to-text mapping
 * shared by live indexing and full rebuilds.
 */

import {
  type AgentEvent,
  assertNever,
  isRecord,
  type RuntimeEvent,
  type StreamItem,
} from '@dirijen/protocol';
import { stringifyValue } from './text.ts';

/** Bumped when index extraction/columns change; a mismatch triggers one rebuild. */
export const SEARCH_INDEX_VERSION = 3;

/** Quick search finds prompts, replies and titles; regex search reads transcripts. */
export const isQuickSearchBlock = (blockType: string | null | undefined): boolean =>
  blockType === 'text' || blockType === 'session';

interface ExtractedText {
  text: string;
  role: string;
  blockType?: string;
  /** Present for streamed deltas that the indexer coalesces before writing. */
  delta?: 'text' | 'thinking';
}

type Extraction = ExtractedText | null;

type Extractors<E extends { type: string }> = {
  [T in E['type']]: (event: Extract<E, { type: T }>) => Extraction;
};

const NO_INDEX: Extraction = null;
const ignoreEvent = (): Extraction => NO_INDEX;

const RUNTIME_EXTRACTORS: Extractors<RuntimeEvent> = {
  'prompt.submitted': (event) =>
    typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'user', blockType: 'text' }
      : null,
  'session.created': ignoreEvent,
  'session.state': ignoreEvent,
  'session.closed': ignoreEvent,
  'prompt.queued': ignoreEvent,
  'prompt.dropped': ignoreEvent,
  'steer.sent': ignoreEvent,
  'session.rolledBack': ignoreEvent,
  'session.model': ignoreEvent,
  'session.mode': ignoreEvent,
  'session.effort': ignoreEvent,
  'session.commands': ignoreEvent,
  'session.mcpServers': ignoreEvent,
  'session.config': ignoreEvent,
  'session.deleted': ignoreEvent,
  'attention.answered': ignoreEvent,
  'attention.expired': ignoreEvent,
  'stream.lagged': ignoreEvent,
  'adapter.registered': ignoreEvent,
  'adapter.unregistered': ignoreEvent,
  'adapter.probed': ignoreEvent,
  'recall.applied': ignoreEvent,
  'recall.skipped': ignoreEvent,
};

const AGENT_EXTRACTORS: Extractors<AgentEvent> = {
  'text.delta': (event) =>
    typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'assistant', blockType: 'text', delta: 'text' }
      : null,
  'thinking.delta': (event) =>
    typeof event.text === 'string' && event.text !== ''
      ? { text: event.text, role: 'assistant', blockType: 'thinking', delta: 'thinking' }
      : null,
  'tool.call': (event) => {
    const parts = [
      typeof event.name === 'string' ? event.name : '',
      typeof event.title === 'string' ? event.title : '',
      event.locations !== undefined ? stringifyValue(event.locations) : '',
      event.input !== undefined ? stringifyValue(event.input) : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'tool_call' } : null;
  },
  'tool.result': (event) => {
    const parts = [
      typeof event.name === 'string' ? event.name : '',
      typeof event.status === 'string' ? event.status : '',
      event.result !== undefined ? stringifyValue(event.result) : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'tool_result' } : null;
  },
  diff: (event) => {
    const parts = [
      typeof event.path === 'string' ? event.path : '',
      typeof event.change === 'string' ? event.change : '',
      typeof event.unified === 'string' ? event.unified : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? { text: parts.join('\n'), role: 'tool', blockType: 'diff' } : null;
  },
  'turn.completed': (event) => {
    const eventRecord: Record<string, unknown> | undefined = isRecord(event) ? event : undefined;
    const text = eventRecord?.['text'];
    return typeof text === 'string' && text !== '' ? { text, role: 'assistant', blockType: 'text' } : null;
  },
  error: (event) =>
    typeof event.message === 'string' && event.message !== ''
      ? { text: event.message, role: 'assistant', blockType: 'error' }
      : null,
  compaction: (event) =>
    typeof event.status === 'string'
      ? { text: `[compaction: ${event.status}]`, role: 'system', blockType: 'compaction' }
      : null,
  'session.info': (event) =>
    typeof event.title === 'string' && event.title !== ''
      ? { text: event.title, role: 'session', blockType: 'session' }
      : null,

  // Deliberately not indexed as standalone recall material.
  'session.started': ignoreEvent,
  'turn.started': ignoreEvent,
  'tool.progress': ignoreEvent,
  'subagent.started': ignoreEvent,
  'subagent.finished': ignoreEvent,
  plan: ignoreEvent,
  commands: ignoreEvent,
  config: ignoreEvent,
  'mcp.servers': ignoreEvent,
  suggestions: ignoreEvent,
  'task.started': ignoreEvent,
  'task.updated': ignoreEvent,
  'task.finished': ignoreEvent,
  'permission.request': ignoreEvent,
  usage: ignoreEvent,
  state: ignoreEvent,
  notice: ignoreEvent,
  retry: ignoreEvent,
  quota: ignoreEvent,
  raw: ignoreEvent,
};

/**
 * The searchable text one log item contributes, or `null` when it carries
 * none. Covers prompts, streamed assistant/thinking deltas, tool calls and
 * results, diffs, errors, compaction markers, titles, and the legacy
 * completed-turn text field. Deltas carry `delta` so the indexer can coalesce
 * them into one chunk per contiguous run.
 */
export const extractIndexText = (item: StreamItem): Extraction => {
  if (!item.sessionId || !isRecord(item.event)) return null;
  if (item.stream === 'runtime') {
    const extractor = RUNTIME_EXTRACTORS[item.event.type] as
      | ((event: RuntimeEvent) => Extraction)
      | undefined;
    if (extractor === undefined) return assertNever(item.event as never, 'unhandled runtime event');
    return extractor(item.event);
  }
  const extractor = AGENT_EXTRACTORS[item.event.type] as ((event: AgentEvent) => Extraction) | undefined;
  if (extractor === undefined) return assertNever(item.event as never, 'unhandled agent event');
  return extractor(item.event);
};
