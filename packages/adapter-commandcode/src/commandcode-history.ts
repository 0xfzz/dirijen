/**
 * Command Code's persisted v3 transcript, folded into Dirijen `Message[]`.
 *
 * The file is a session header plus a tree of entries linked by `parentId`.
 * The active branch is the parent chain ending at the last entry; metadata
 * entries are skipped. Message entries use Command Code's internal V2 content
 * parts (`text`, `reasoning`, `tool-call`, `tool-result`, `image`), so tool
 * results attach to their matching tool-call block rather than becoming a
 * separate message.
 */
import {
  extractTextBlocks,
  isRecord,
  normalizeToolHistoryBlock,
  obj,
  pageNewestFirst,
  releaseEvictedToolCalls,
  str,
} from '@dirijen/harness-kit';
import { normalizeTranscriptUserText, sanitizeTranscriptMedia } from '@dirijen/harness-kit/normalize';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type Block,
  type Message,
  type NativeHistoryPage,
  type NativeHistoryRequest,
  parseJson,
} from '@dirijen/protocol/adapter';
import {
  isInternalCommandCodeTool,
  normalizeCommandCodeAssistantText,
  normalizeCommandCodeToolOutput,
} from './commandcode-normalize.ts';
import { findCommandCodeSessionFile, parseCommandCodeSessionHeader } from './commandcode-sessions.ts';
import { commandCodeTools } from './commandcode-tools.ts';
import { stripTrailingCr } from './commandcode-transcript.ts';

type ToolBlock = Extract<Block, { type: 'tool_call' }>;

interface EntryRecord {
  lineIndex: number;
  record: Record<string, unknown>;
}

function parseRecord(text: string): Record<string, unknown> | undefined {
  return obj(parseJson(text));
}

function timestampMs(record: Record<string, unknown>): number {
  const timestamp = record['timestamp'];
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  if (typeof timestamp === 'string') {
    const parsed = Date.parse(timestamp);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function outputText(output: unknown, toolName?: string): string | undefined {
  if (typeof output === 'string' && output !== '') {
    return normalizeCommandCodeToolOutput(output, toolName);
  }
  const record = isRecord(output) ? output : undefined;
  if (!record) return undefined;
  for (const key of ['value', 'text', 'output', 'message', 'content']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') {
      return normalizeCommandCodeToolOutput(value, toolName);
    }
  }
  const blocks = extractTextBlocks(output);
  return blocks && blocks !== '' ? normalizeCommandCodeToolOutput(blocks, toolName) : undefined;
}

function toolOutputFailed(output: unknown, part: Record<string, unknown>): boolean {
  if (part['isError'] === true) return true;
  if (isRecord(output) && output['type'] === 'error-text') return true;
  if (isRecord(output) && output['isError'] === true) return true;
  return false;
}

function attachToolResult(part: Record<string, unknown>, toolBlocks: Map<string, ToolBlock>): void {
  const toolCallId = str(part['toolCallId']) ?? str(part['tool_use_id']) ?? str(part['id']);
  if (!toolCallId) return;
  const block = toolBlocks.get(toolCallId);
  if (!block) return;
  const output = part['output'] ?? part['content'] ?? part['result'];
  block.status = toolOutputFailed(output, part) ? 'failed' : 'ok';
  const text = outputText(output, block.name);
  if (text !== undefined) {
    block.output = text;
    block.result = text;
  } else if (output !== undefined) {
    block.result = sanitizeTranscriptMedia(output);
  }
  normalizeToolHistoryBlock(block, commandCodeTools);
}

function activeEntries(entries: EntryRecord[]): EntryRecord[] {
  if (entries.length === 0) return entries;
  const byId = new Map<string, EntryRecord>();
  for (const entry of entries) {
    const id = str(entry.record['id']);
    if (id) byId.set(id, entry);
  }
  const hasParentLinks = entries.some(
    (entry) => entry.record['parentId'] !== undefined && entry.record['parentId'] !== null,
  );
  if (!hasParentLinks) return entries.filter((entry) => entry.record['type'] === 'message');

  const chain: EntryRecord[] = [];
  const seen = new Set<string>();
  let current: EntryRecord | undefined = entries[entries.length - 1];
  while (current) {
    const id = str(current.record['id']);
    if (!id || seen.has(id)) break;
    seen.add(id);
    chain.push(current);
    const parentId = str(current.record['parentId']);
    if (!parentId) break;
    current = byId.get(parentId);
  }
  chain.reverse();
  if (chain.some((entry) => entry.record['type'] === 'message')) return chain;
  return entries.filter((entry) => entry.record['type'] === 'message');
}

function contentParts(content: unknown): unknown[] {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return [];
}

interface CommandCodeFoldState {
  sessionId: string;
  toolBlocks: Map<string, ToolBlock>;
}

function commandCodeMediaBlock(part: Record<string, unknown>, isImage: boolean): Block {
  const placeholder = sanitizeTranscriptMedia(part);
  return {
    type: 'text',
    text: typeof placeholder === 'string' ? placeholder : isImage ? '[image]' : '[document]',
  };
}

function foldCommandCodeUserPart(part: unknown, toolBlocks: Map<string, ToolBlock>): Block | undefined {
  if (typeof part === 'string') {
    const normalized = normalizeTranscriptUserText(part);
    return normalized === undefined ? undefined : { type: 'text', text: normalized };
  }
  if (!isRecord(part)) return undefined;
  if (part['type'] === 'text') {
    const said = str(part['text']);
    const normalized = said === undefined ? undefined : normalizeTranscriptUserText(said);
    return normalized === undefined ? undefined : { type: 'text', text: normalized };
  }
  if (part['type'] === 'image' || part['type'] === 'document' || part['type'] === 'file') {
    return commandCodeMediaBlock(part, part['type'] === 'image');
  }
  if (part['type'] === 'tool-result') attachToolResult(part, toolBlocks);
  return undefined;
}

function foldCommandCodeUser(
  entry: EntryRecord,
  message: Record<string, unknown>,
  state: CommandCodeFoldState,
): Message | undefined {
  const blocks = contentParts(message['content'])
    .map((part) => foldCommandCodeUserPart(part, state.toolBlocks))
    .filter((block): block is Block => block !== undefined);
  if (blocks.length === 0) return undefined;
  return {
    id: `native_${entry.lineIndex}`,
    sessionId: state.sessionId,
    seq: entry.lineIndex,
    at: timestampMs(entry.record),
    role: 'user',
    blocks,
  };
}

function foldCommandCodeAssistantToolCall(
  part: Record<string, unknown>,
  toolBlocks: Map<string, ToolBlock>,
): ToolBlock | undefined {
  const id = str(part['toolCallId']) ?? str(part['id']);
  if (!id) return undefined;
  const name = str(part['toolName']) ?? str(part['name']) ?? 'tool';
  const input = sanitizeTranscriptMedia(part['input'] ?? part['arguments']);
  const toolBlock: ToolBlock = {
    type: 'tool_call',
    id,
    name,
    ...(input === undefined ? {} : { input }),
    status: 'in_progress',
    ...(isInternalCommandCodeTool(name) ? { briefHidden: true } : {}),
  };
  normalizeToolHistoryBlock(toolBlock, commandCodeTools);
  toolBlocks.set(id, toolBlock);
  return toolBlock;
}

function foldCommandCodeAssistantPart(part: unknown, toolBlocks: Map<string, ToolBlock>): Block | undefined {
  if (typeof part === 'string') {
    const normalized = normalizeCommandCodeAssistantText(part);
    return normalized === '' ? undefined : { type: 'text', text: normalized };
  }
  if (!isRecord(part)) return undefined;
  const partType = str(part['type']);
  if (partType === 'text' || partType === 'reasoning' || partType === 'thinking') {
    const raw = partType === 'text' ? str(part['text']) : (str(part['text']) ?? str(part['thinking']));
    if (raw === undefined) return undefined;
    const normalized = normalizeCommandCodeAssistantText(raw);
    if (normalized === '') return undefined;
    return { type: partType === 'text' ? 'text' : 'thinking', text: normalized };
  }
  if (partType === 'tool-call') return foldCommandCodeAssistantToolCall(part, toolBlocks);
  if (partType === 'tool-result') {
    attachToolResult(part, toolBlocks);
    return undefined;
  }
  if (partType === 'image' || partType === 'document' || partType === 'file') {
    return commandCodeMediaBlock(part, partType === 'image');
  }
  return undefined;
}

function foldCommandCodeAssistant(
  entry: EntryRecord,
  message: Record<string, unknown>,
  state: CommandCodeFoldState,
): Message | undefined {
  const blocks = contentParts(message['content'])
    .map((part) => foldCommandCodeAssistantPart(part, state.toolBlocks))
    .filter((block): block is Block => block !== undefined);
  if (blocks.length === 0) return undefined;
  const model = str(entry.record['model']) ?? str(message['model']);
  return {
    id: `native_${entry.lineIndex}`,
    sessionId: state.sessionId,
    seq: entry.lineIndex,
    at: timestampMs(entry.record),
    role: 'assistant',
    blocks,
    ...(model === undefined ? {} : { model }),
  };
}

function foldCommandCodeEntry(entry: EntryRecord, state: CommandCodeFoldState): Message | undefined {
  if (entry.record['type'] !== 'message' || !isRecord(entry.record['message'])) return undefined;
  const message = entry.record['message'];
  const role = str(message['role']);
  if (role === 'user') return foldCommandCodeUser(entry, message, state);
  if (role === 'assistant') return foldCommandCodeAssistant(entry, message, state);
  if (role !== 'tool') return undefined;
  for (const part of contentParts(message['content'])) {
    if (isRecord(part) && part['type'] === 'tool-result') attachToolResult(part, state.toolBlocks);
  }
  return undefined;
}

function createCommandCodeEntryFold(
  sessionId: string,
  toolBlocks = new Map<string, ToolBlock>(),
): (entry: EntryRecord) => Message | undefined {
  const state: CommandCodeFoldState = { sessionId, toolBlocks };
  return (entry) => foldCommandCodeEntry(entry, state);
}

function foldCommandCodeEntries(entries: EntryRecord[], sessionId: string): Message[] {
  const foldEntry = createCommandCodeEntryFold(sessionId);
  const messages: Message[] = [];
  for (const entry of activeEntries(entries)) {
    const message = foldEntry(entry);
    if (message) messages.push(message);
  }
  return messages.sort((a, b) => a.seq - b.seq);
}

export function foldCommandCodeTranscript(text: string, sessionId: string): Message[] {
  const lines = text.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim() !== '');
  if (headerIndex === -1) return [];
  const header = parseCommandCodeSessionHeader(lines[headerIndex] ?? '');
  if (!header) return [];

  const entries: EntryRecord[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw || raw.trim() === '') continue;
    const record = parseRecord(raw);
    if (!record) continue;
    entries.push({ lineIndex: index, record });
  }
  return foldCommandCodeEntries(entries, sessionId);
}

interface CommandCodeBranchNode {
  id?: string;
  parentId?: string;
  type?: string;
  lineIndex: number;
}

type CommandCodeParsedLine =
  | { kind: 'skip' }
  | { kind: 'header' }
  | { kind: 'invalid-header' }
  | { kind: 'entry'; entry: EntryRecord };

function parseCommandCodeLine(raw: string, lineIndex: number, headerSeen: boolean): CommandCodeParsedLine {
  const line = stripTrailingCr(raw);
  if (!headerSeen) {
    if (line.trim() === '') return { kind: 'skip' };
    return parseCommandCodeSessionHeader(line) ? { kind: 'header' } : { kind: 'invalid-header' };
  }
  if (line.trim() === '') return { kind: 'skip' };
  const record = parseRecord(line);
  return record ? { kind: 'entry', entry: { lineIndex, record } } : { kind: 'skip' };
}

interface CommandCodeBranchState {
  byId: Map<string, CommandCodeBranchNode>;
  last: CommandCodeBranchNode | undefined;
}

function traceCommandCodeBranch(state: CommandCodeBranchState): { active: Set<number>; hasMessage: boolean } {
  const active = new Set<number>();
  const seen = new Set<string>();
  let hasMessage = false;
  let current = state.last;
  while (current) {
    const id = current.id;
    if (!id || seen.has(id)) break;
    seen.add(id);
    active.add(current.lineIndex);
    hasMessage ||= current.type === 'message';
    current = current.parentId ? state.byId.get(current.parentId) : undefined;
  }
  return { active, hasMessage };
}

/** Return physical line indexes on the active parent chain, or all message lines. */
async function commandCodeActiveLines(
  lines: AsyncIterable<string>,
): Promise<Set<number> | 'messages' | undefined> {
  const state: CommandCodeBranchState = { byId: new Map(), last: undefined };
  let hasParentLinks = false;
  let headerSeen = false;
  let lineIndex = -1;
  for await (const raw of lines) {
    lineIndex += 1;
    const parsed = parseCommandCodeLine(raw, lineIndex, headerSeen);
    if (parsed.kind === 'invalid-header') return undefined;
    if (parsed.kind === 'header') {
      headerSeen = true;
      continue;
    }
    if (parsed.kind !== 'entry') continue;
    const { record } = parsed.entry;
    hasParentLinks ||= record['parentId'] !== undefined && record['parentId'] !== null;
    const id = str(record['id']);
    const parentId = str(record['parentId']);
    const type = str(record['type']);
    const node: CommandCodeBranchNode = {
      lineIndex,
      ...(id ? { id } : {}),
      ...(parentId === undefined ? {} : { parentId }),
      ...(type === undefined ? {} : { type }),
    };
    if (id) state.byId.set(id, node);
    state.last = node;
  }
  if (!headerSeen) return undefined;
  if (!hasParentLinks) return 'messages';

  const chain = traceCommandCodeBranch(state);
  return chain.hasMessage ? chain.active : 'messages';
}

async function readCommandCodeWindow(
  lines: () => AsyncIterable<string>,
  sessionId: string,
  cursor: string | undefined,
  requestedLimit: number | undefined,
): Promise<NativeHistoryPage> {
  const window = pageNewestFirst(cursor, requestedLimit);
  const activeLines = await commandCodeActiveLines(lines());
  if (activeLines === undefined) return { messages: [] };

  const toolBlocks = new Map<string, ToolBlock>();
  const foldEntry = createCommandCodeEntryFold(sessionId, toolBlocks);
  let headerSeen = false;
  let lineIndex = -1;
  for await (const raw of lines()) {
    lineIndex += 1;
    const parsed = parseCommandCodeLine(raw, lineIndex, headerSeen);
    if (parsed.kind === 'invalid-header') return { messages: [] };
    if (parsed.kind === 'header') {
      headerSeen = true;
      continue;
    }
    if (parsed.kind !== 'entry') continue;
    const { entry } = parsed;
    const { record } = entry;
    if (activeLines === 'messages' ? record['type'] !== 'message' : !activeLines.has(lineIndex)) continue;
    const message = foldEntry(entry);
    if (!message) continue;
    releaseEvictedToolCalls(window.add(message).released, toolBlocks);
  }
  return window.page();
}

export async function readCommandCodeHistory(
  opts: NativeHistoryRequest & { ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = await findCommandCodeSessionFile(opts.nativeId, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ctx,
  });
  if (!path) return { messages: [] };
  return readCommandCodeWindow(() => ctx.fs.readLines(path), opts.nativeId, opts.cursor, opts.limit);
}
