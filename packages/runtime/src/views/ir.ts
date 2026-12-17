/**
 * Transcript IR: the canonical, harness-neutral intermediate representation
 * that receives stable line numbers once. Views only select, truncate and
 * annotate these nodes; they never reorder or renumber.
 */
import type { Block, Message, RecallSource } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import { redactSecrets } from '../redact.ts';
import { emitDict, sanitizeText } from './tokenizer.ts';

export const SEP = '══════════════════════════════';

export type SectionRole = 'user' | 'assistant' | 'tool' | 'tool_error' | 'system';

export interface IrNode {
  type: string;
  content: string[];
  searchable: boolean;
  sec?: number;
  blk?: number;
  role?: SectionRole;
  startLine?: number;
  endLine?: number;
  seq?: number;
  blockId?: string;
  toolSummary?: string;
  toolId?: string;
  toolName?: string;
  briefHidden?: boolean;
  compactSummary?: boolean;
  contentBrief?: string[] | null;
  contentView?: string[] | null;
}

export interface TranscriptStats {
  models: string[];
  apiCalls: number;
  toolUses: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  durationSeconds?: number;
  costUsd?: number;
}

export interface CompiledTranscript {
  sessionId: string;
  projectionHeadSeq: number;
  source: RecallSource;
  nodes: IrNode[];
  /** Lossless full-view lines (including the stats footer). */
  lines: string[];
  /** Line count of the IR body (stats footer excluded). */
  irLineCount: number;
  compactSummary: boolean;
  redactionCount: number;
  stats?: TranscriptStats;
}

interface BuildContext {
  sessionId: string;
  projectionHeadSeq: number;
  source: RecallSource;
  redact: boolean;
  redactionCount: number;
  nodes: IrNode[];
  nextSec: number;
  nextBlk: number;
  compactSummary: boolean;
}

function clean(ctx: BuildContext, text: string): string {
  const sanitized = sanitizeText(text);
  if (!ctx.redact) return sanitized;
  const result = redactSecrets(sanitized);
  ctx.redactionCount += result.count;
  return result.text;
}

function shortId(id: string): string {
  return id.length > 6 ? id.slice(-6) : id;
}

function scalarText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') parts.push(item);
      else if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string') {
        parts.push(item['text']);
      } else if (isRecord(item) && (item['type'] === 'image' || item['type'] === 'document')) {
        const kind = item['type'] === 'image' ? 'image' : 'document';
        parts.push(`[${kind}]`);
      } else if (isRecord(item) && typeof item['text'] === 'string') {
        parts.push(item['text']);
      } else parts.push(scalarText(item));
    }
    return parts.join('\n\n');
  }
  if (isRecord(value)) {
    if (typeof value['text'] === 'string') return value['text'];
    if (typeof value['output'] === 'string') return value['output'];
    return emitDict(value);
  }
  return String(value);
}

function hasMeaningfulInput(value: unknown): boolean {
  if (value === undefined) return false;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

const INPUT_FIELDS = [
  'file_path',
  'path',
  'filePath',
  'file',
  'pattern',
  'query',
  'command',
  'cmd',
  'url',
  'description',
  'skill',
  'name',
  'target',
] as const;

function toolTarget(block: Extract<Block, { type: 'tool_call' }>): string {
  const located = block.locations?.[0]?.path;
  if (located !== undefined && located !== '') return located;
  if (block.title !== undefined && block.title !== '') return block.title;
  if (isRecord(block.input)) {
    for (const key of INPUT_FIELDS) {
      const value = block.input[key];
      if (typeof value === 'string' && value !== '') return value;
      if (typeof value === 'number') return String(value);
    }
  }
  return '';
}

function toolSummary(block: Extract<Block, { type: 'tool_call' }>): string {
  const target = toolTarget(block);
  return target ? `* ${block.name} "${target}"` : `* ${block.name}`;
}

/** Open a section: separator (when not first), header, then return the section id. */
function openSection(ctx: BuildContext, header: string, role: SectionRole): number {
  const sec = ctx.nextSec;
  if (sec > 0) ctx.nodes.push({ type: 'meta', content: ['', SEP], searchable: false });
  ctx.nodes.push({ type: 'meta_header', content: [header, ''], searchable: false, sec, role });
  ctx.nextSec += 1;
  return sec;
}

function pushMeta(ctx: BuildContext, sec: number, blk: number, line: string, extra?: Partial<IrNode>): void {
  ctx.nodes.push({ type: 'meta', content: [clean(ctx, line)], searchable: false, sec, blk, ...extra });
}

function pushContent(
  ctx: BuildContext,
  sec: number,
  blk: number,
  type: string,
  text: string,
  searchable: boolean,
  extra?: Partial<IrNode>,
): void {
  ctx.nodes.push({
    type,
    content: text.split('\n'),
    searchable,
    sec,
    blk,
    ...extra,
  });
}

function emitThinking(ctx: BuildContext, sec: number, text: string): boolean {
  const cleaned = clean(ctx, text);
  if (!cleaned) return false;
  const blk = ctx.nextBlk;
  pushMeta(ctx, sec, blk, '>>>thinking');
  pushContent(ctx, sec, blk, 'thinking', cleaned, true);
  pushMeta(ctx, sec, blk, '<<<thinking');
  ctx.nextBlk += 1;
  return true;
}

function emitBlocks(
  ctx: BuildContext,
  sec: number,
  message: Message,
  blocks: readonly Block[],
  textType: 'user' | 'assistant' | 'system',
  deferredResults: Array<{ result: string; failed: boolean; name: string; id: string }>,
): boolean {
  let any = false;
  for (const block of blocks) {
    if (block.type === 'text') {
      const text = clean(ctx, block.text);
      if (!text) continue;
      const compactMarker = /^\[compact summary\b/.test(text.trim());
      const blk = ctx.nextBlk;
      pushContent(ctx, sec, blk, textType, text, !compactMarker, {
        seq: message.seq,
        blockId: `${message.id}:text`,
        ...(compactMarker ? { compactSummary: true } : {}),
      });
      if (compactMarker) ctx.compactSummary = true;
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'thinking') {
      if (emitThinking(ctx, sec, block.text)) any = true;
    } else if (block.type === 'tool_call') {
      const blk = ctx.nextBlk;
      const id = block.id ?? '';
      const name = block.name || 'tool';
      const summary = clean(ctx, toolSummary(block));
      const meta: Partial<IrNode> = {
        toolSummary: summary,
        toolId: id,
        toolName: name,
        ...(block.briefHidden === true ? { briefHidden: true } : {}),
      };
      pushMeta(ctx, sec, blk, `>>>tool_call ${name}:${shortId(id)}`, meta);
      if (hasMeaningfulInput(block.input)) {
        pushContent(ctx, sec, blk, 'tool_call', clean(ctx, emitDict(block.input)), true, {
          seq: message.seq,
          blockId: id,
          toolId: id,
          toolName: name,
        });
      }
      pushMeta(ctx, sec, blk, '<<<tool_call');
      ctx.nextBlk += 1;
      any = true;
      const raw =
        block.output !== undefined && block.output !== ''
          ? block.output
          : block.result !== undefined
            ? scalarText(block.result)
            : '';
      if (block.status === 'ok' || block.status === 'failed' || block.status === 'declined') {
        deferredResults.push({
          result: raw,
          failed: block.status === 'failed',
          name,
          id,
        });
      }
    } else if (block.type === 'diff') {
      const blk = ctx.nextBlk;
      pushMeta(ctx, sec, blk, `>>>diff ${block.path}`);
      const body =
        block.unified && block.unified !== ''
          ? clean(ctx, block.unified)
          : `[${block.change ?? 'change'}] ${block.path}`;
      pushContent(ctx, sec, blk, 'diff', body, true, {
        seq: message.seq,
        blockId: block.path,
      });
      pushMeta(ctx, sec, blk, '<<<diff');
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'error') {
      const blk = ctx.nextBlk;
      const details = [block.message, block.code ? `code: ${block.code}` : '', block.failureClass ?? '']
        .filter((part) => part !== '')
        .join('\n');
      pushContent(ctx, sec, blk, 'error', clean(ctx, details), true, {
        seq: message.seq,
      });
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'compaction') {
      const blk = ctx.nextBlk;
      const tokens = [
        block.tokensBefore !== undefined ? `${block.tokensBefore} before` : '',
        block.tokensAfter !== undefined ? `${block.tokensAfter} after` : '',
      ]
        .filter((part) => part !== '')
        .join(', ');
      pushContent(
        ctx,
        sec,
        blk,
        'compaction',
        `[compaction: ${block.status}${tokens ? ` (${tokens})` : ''}]`,
        false,
        { compactSummary: true, seq: message.seq },
      );
      if (block.status === 'completed') {
        ctx.compactSummary = true;
      }
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'plan') {
      const blk = ctx.nextBlk;
      const lines = [
        ...(block.title ? [`plan: ${block.title}`] : ['plan:']),
        ...block.steps.map((step) => `- ${step.title}${step.status ? ` [${step.status}]` : ''}`),
      ];
      pushContent(ctx, sec, blk, 'plan', clean(ctx, lines.join('\n')), true, { seq: message.seq });
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'notice') {
      const blk = ctx.nextBlk;
      pushContent(ctx, sec, blk, 'notice', clean(ctx, `[${block.level}] ${block.message}`), true, {
        seq: message.seq,
      });
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'retry') {
      const blk = ctx.nextBlk;
      const tail = block.willRetry ? 'retrying' : 'final';
      pushContent(
        ctx,
        sec,
        blk,
        'retry',
        clean(ctx, `[retry ${block.attempt} ${tail}] ${block.reason}`),
        true,
        {
          seq: message.seq,
        },
      );
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'attention') {
      const blk = ctx.nextBlk;
      const lines = [`[${block.kind}] ${block.title}`];
      if (block.detail) lines.push(block.detail);
      if (block.outcome) lines.push(`outcome: ${block.outcome.type}`);
      pushContent(ctx, sec, blk, 'attention', clean(ctx, lines.join('\n')), true, {
        seq: message.seq,
      });
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'task') {
      const blk = ctx.nextBlk;
      const title = block.title ? ` ${block.title}` : '';
      const output = block.output ? `\n${block.output}` : '';
      pushContent(
        ctx,
        sec,
        blk,
        'task',
        clean(ctx, `[task:${block.kind ?? 'other'}:${block.status}]${title}${output}`),
        true,
        { seq: message.seq, blockId: block.taskId },
      );
      ctx.nextBlk += 1;
      any = true;
    } else if (block.type === 'subagent') {
      const blk = ctx.nextBlk;
      const title = block.title ? ` ${block.title}` : '';
      pushContent(
        ctx,
        sec,
        blk,
        'subagent',
        clean(ctx, `[subagent:${block.status}] ${block.agentId}${title}`),
        true,
        { seq: message.seq, blockId: block.agentId },
      );
      ctx.nextBlk += 1;
      any = true;
    }
    // `usage` blocks feed the stats footer, never inline view lines.
  }
  return any;
}

function emitToolResult(
  ctx: BuildContext,
  item: { result: string; failed: boolean; name: string; id: string },
  seq: number,
): void {
  const role: SectionRole = item.failed ? 'tool_error' : 'tool';
  const headerTag = item.failed ? 'tool_error' : 'tool';
  const sec = openSection(ctx, `[${headerTag}] ${item.name}:${shortId(item.id)}`, role);
  const blk = ctx.nextBlk;
  const content = clean(ctx, item.result);
  pushContent(ctx, sec, blk, item.failed ? 'tool_error' : 'tool_result', content, true, {
    seq,
    toolId: item.id,
    toolName: item.name,
    blockId: item.id,
  });
  ctx.nextBlk += 1;
}

function collectStats(messages: readonly Message[]): { stats?: TranscriptStats; lines: string[] } {
  const models = new Set<string>();
  let apiCalls = 0;
  let toolUses = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreateTokens = 0;
  let costUsd = 0;
  const times: number[] = [];
  for (const message of messages) {
    if (message.at > 0) times.push(message.at);
    if (message.role === 'assistant' && message.model) models.add(message.model);
    for (const block of message.blocks) {
      if (block.type === 'tool_call') toolUses += 1;
      if (block.type === 'usage') {
        apiCalls += 1;
        inputTokens += block.inputTokens ?? 0;
        outputTokens += block.outputTokens ?? 0;
        cacheReadTokens += block.cachedInputTokens ?? 0;
        cacheCreateTokens += block.cacheWriteTokens ?? 0;
        costUsd += block.costUsd ?? 0;
      }
    }
  }
  if (apiCalls === 0) return { lines: [] };
  const duration =
    times.length >= 2 ? Math.max(0, Math.round((Math.max(...times) - Math.min(...times)) / 1000)) : undefined;
  const stats: TranscriptStats = {
    models: [...models].sort(),
    apiCalls,
    toolUses,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    ...(duration !== undefined ? { durationSeconds: duration } : {}),
    ...(costUsd > 0 ? { costUsd } : {}),
  };
  const own = inputTokens + cacheReadTokens + cacheCreateTokens + outputTokens;
  const ownEff = Math.round(
    inputTokens + cacheReadTokens * 0.1 + cacheCreateTokens * 1.25 + outputTokens * 5,
  );
  const lines = [SEP, '[stats]', ''];
  lines.push(`model: ${stats.models.join(', ')}`);
  lines.push(`api_calls: ${apiCalls}  tool_uses: ${toolUses}`);
  if (duration !== undefined) {
    const minutes = Math.floor(duration / 60);
    const seconds = duration % 60;
    lines.push(
      minutes ? `duration: ${minutes}m${String(seconds).padStart(2, '0')}s` : `duration: ${seconds}s`,
    );
  }
  const parts: string[] = [];
  if (inputTokens) parts.push(`input: ${inputTokens}`);
  if (cacheReadTokens) parts.push(`cache_read: ${cacheReadTokens}`);
  if (cacheCreateTokens) parts.push(`cache_create: ${cacheCreateTokens}`);
  if (parts.length > 0) lines.push(parts.join('  '));
  lines.push(`output: ${outputTokens}`);
  lines.push(`total: ${own} (effective: ${ownEff})`);
  if (costUsd > 0) lines.push(`cost_usd: ${costUsd.toFixed(4)}`);
  return { stats, lines };
}

export function assignLines(nodes: IrNode[]): number {
  let line = 0;
  let prevBlk: number | undefined;
  for (const node of nodes) {
    const content = node.content;
    if (content.length === 0) continue;
    const blk = node.blk;
    if (blk !== undefined && prevBlk !== undefined && blk !== prevBlk) line += 1;
    node.startLine = line;
    line += content.length;
    node.endLine = line - 1;
    if (blk !== undefined) prevBlk = blk;
    else if (content.includes(SEP)) prevBlk = undefined;
  }
  return line;
}

export function buildTranscriptIr(input: {
  sessionId: string;
  messages: readonly Message[];
  projectionHeadSeq: number;
  source: RecallSource;
  redact?: boolean;
}): CompiledTranscript {
  const ctx: BuildContext = {
    sessionId: input.sessionId,
    projectionHeadSeq: input.projectionHeadSeq,
    source: input.source,
    redact: input.redact ?? true,
    redactionCount: 0,
    nodes: [],
    nextSec: 0,
    nextBlk: 0,
    compactSummary: false,
  };
  for (const message of input.messages) {
    if (message.role === 'user') {
      const hasCompact = message.blocks.some(
        (block) => block.type === 'text' && /^\[compact summary\b/.test(block.text.trim()),
      );
      const header = hasCompact ? '[user]' : '[user]';
      const sec = openSection(ctx, header, 'user');
      const deferred: Array<{ result: string; failed: boolean; name: string; id: string }> = [];
      const emitted = emitBlocks(ctx, sec, message, message.blocks, 'user', deferred);
      for (const item of deferred) emitToolResult(ctx, item, message.seq);
      if (!emitted && deferred.length === 0) {
        // Empty user sections are not part of the thread.
        trimEmptySection(ctx, sec);
      }
    } else if (message.role === 'assistant') {
      const sec = openSection(ctx, '[assistant]', 'assistant');
      const deferred: Array<{ result: string; failed: boolean; name: string; id: string }> = [];
      const emitted = emitBlocks(ctx, sec, message, message.blocks, 'assistant', deferred);
      for (const item of deferred) emitToolResult(ctx, item, message.seq);
      if (!emitted && deferred.length === 0) trimEmptySection(ctx, sec);
    } else if (message.role === 'tool') {
      const sec = openSection(ctx, '[tool]', 'tool');
      const deferred: Array<{ result: string; failed: boolean; name: string; id: string }> = [];
      const emitted = emitBlocks(ctx, sec, message, message.blocks, 'system', deferred);
      if (!emitted) trimEmptySection(ctx, sec);
    } else {
      const sec = openSection(ctx, '[system]', 'system');
      const deferred: Array<{ result: string; failed: boolean; name: string; id: string }> = [];
      const emitted = emitBlocks(ctx, sec, message, message.blocks, 'system', deferred);
      if (!emitted) trimEmptySection(ctx, sec);
    }
  }
  // Trailing newline sentinel (matches view-oriented transcript layout).
  ctx.nodes.push({ type: 'meta', content: [''], searchable: false });
  const irLineCount = assignLines(ctx.nodes);
  const irLines = emitNodes(ctx.nodes, 'content');
  const { stats, lines: statsLines } = collectStats(input.messages);
  const lines = statsLines.length > 0 ? [...irLines, '', ...statsLines] : irLines;
  return {
    sessionId: ctx.sessionId,
    projectionHeadSeq: ctx.projectionHeadSeq,
    source: ctx.source,
    nodes: ctx.nodes,
    lines,
    irLineCount,
    compactSummary: ctx.compactSummary,
    redactionCount: ctx.redactionCount,
    ...(stats !== undefined ? { stats } : {}),
  };
}

function trimEmptySection(ctx: BuildContext, sec: number): void {
  while (ctx.nodes.length > 0) {
    const node = ctx.nodes[ctx.nodes.length - 1];
    if (node === undefined || node.sec !== sec) break;
    ctx.nodes.pop();
  }
  // Also drop a separator that now precedes nothing.
  const last = ctx.nodes[ctx.nodes.length - 1];
  if (last?.type === 'meta' && last.content.includes(SEP)) ctx.nodes.pop();
  ctx.nextSec = sec;
}

export type ViewContentKey = 'content' | 'contentBrief' | 'contentView';

export function* walkNodes(
  nodes: readonly IrNode[],
  key: ViewContentKey,
): Generator<{ node: IrNode; content: string[]; blank: boolean }> {
  let prevBlk: number | undefined;
  let prevNode: IrNode | undefined;
  for (const node of nodes) {
    const content =
      key === 'content' ? node.content : key === 'contentBrief' ? node.contentBrief : node.contentView;
    if (content === undefined || content === null || content.length === 0) continue;
    const blk = node.blk;
    let blank = false;
    if (blk !== undefined && prevBlk !== undefined && blk !== prevBlk) {
      if (key === 'content') blank = true;
      else {
        const prevSummary = prevNode?.type === 'meta' && prevNode.toolSummary !== undefined;
        const curSummary = node.type === 'meta' && node.toolSummary !== undefined;
        blank = !(prevSummary && curSummary);
      }
    }
    yield { node, content, blank };
    if (blk !== undefined) {
      prevBlk = blk;
      prevNode = node;
    } else if (node.content.includes(SEP)) {
      prevBlk = undefined;
      prevNode = undefined;
    }
  }
}

export function emitNodes(nodes: readonly IrNode[], key: ViewContentKey): string[] {
  const lines: string[] = [];
  for (const item of walkNodes(nodes, key)) {
    if (item.blank) lines.push('');
    lines.push(...item.content);
  }
  return lines;
}
