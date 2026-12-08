/**
 * Markdown rendering for projected transcripts (`GET /api/sessions/:id/export?format=markdown`).
 */

import type { Message } from '@dirijen/core';

type Block = Message['blocks'][number];

export type BlockMarkdownFormatter<T extends Block = Block> = (lines: string[], block: T) => void;

const BLOCK_FORMATTERS = new Map<string, BlockMarkdownFormatter>();

function registerBlockFormatter<K extends Block['type']>(
  type: K,
  formatter: BlockMarkdownFormatter<Extract<Block, { type: K }>>,
): void {
  BLOCK_FORMATTERS.set(type, formatter as BlockMarkdownFormatter);
}

registerBlockFormatter('text', (lines, block) => {
  lines.push('', block.text);
});

registerBlockFormatter('thinking', (lines, block) => {
  lines.push('', '<details><summary>thinking</summary>', '', block.text, '', '</details>');
});

registerBlockFormatter('tool_call', (lines, block) => {
  lines.push('', `**tool** \`${block.name}\` — ${block.status}`);
  if (block.input !== undefined) {
    lines.push('', '```json', JSON.stringify(block.input, null, 2), '```');
  }
  if (block.output) lines.push('', '```', block.output, '```');
  if (block.result !== undefined) {
    lines.push('', '```json', JSON.stringify(block.result, null, 2), '```');
  }
});

registerBlockFormatter('diff', (lines, block) => {
  lines.push('', `**diff** ${block.change ?? 'edit'} \`${block.path}\``);
  if (block.unified) lines.push('', '```diff', block.unified, '```');
});

registerBlockFormatter('task', (lines, block) => {
  lines.push('', `**task** ${block.title ?? block.taskId} — ${block.status}`);
  if (block.output) lines.push('', '```', block.output, '```');
});

registerBlockFormatter('subagent', (lines, block) => {
  lines.push('', `**subagent** ${block.title ?? block.agentId} — ${block.status}`);
});

registerBlockFormatter('attention', (lines, block) => {
  lines.push('', `**attention** (${block.kind}) — ${block.title}`);
  if (block.outcome) lines.push('', `→ ${JSON.stringify(block.outcome)}`);
});

registerBlockFormatter('plan', (lines, block) => {
  lines.push('', `**plan**: ${block.title ?? ''}`);
  for (const step of block.steps) lines.push(`- [${step.status ?? 'pending'}] ${step.title}`);
});

registerBlockFormatter('compaction', (lines, block) => {
  lines.push('', `_compaction: ${block.status}_`);
});

registerBlockFormatter('notice', (lines, block) => {
  lines.push('', `_${block.level}: ${block.message}_`);
});

registerBlockFormatter('retry', (lines, block) => {
  lines.push('', `_retry ${block.attempt}: ${block.reason}${block.willRetry ? '' : ' (final)'}_`);
});

registerBlockFormatter('usage', (lines, block) => {
  lines.push('', `_usage: ${JSON.stringify(block)}_`);
});

registerBlockFormatter('error', (lines, block) => {
  lines.push('', `**error**: ${block.message}`);
});

function appendBlockMarkdown(lines: string[], block: Block): void {
  const formatter = BLOCK_FORMATTERS.get(block.type);
  if (formatter) {
    formatter(lines, block);
    return;
  }
  lines.push('', `_${String((block as { type: string }).type)}: ${JSON.stringify(block)}_`);
}

export function toMarkdown(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    lines.push(`## ${message.role}${message.agentId ? ` (subagent ${message.agentId})` : ''}`);
    for (const block of message.blocks) appendBlockMarkdown(lines, block);
    lines.push('');
  }
  return lines.join('\n').trim();
}
