/**
 * Markdown rendering for projected transcripts (`sessions.export(id, 'markdown')`).
 */

import type { Block, Message } from '../contract/message.ts';
import { never } from './errors.ts';

function appendBlockMarkdown(lines: string[], block: Block): void {
  switch (block.type) {
    case 'text':
      lines.push('', block.text);
      return;
    case 'thinking':
      lines.push('', '<details><summary>thinking</summary>', '', block.text, '', '</details>');
      return;
    case 'tool_call':
      lines.push('', `**tool** \`${block.name}\` — ${block.status}`);
      if (block.input !== undefined) {
        lines.push('', '```json', JSON.stringify(block.input, null, 2), '```');
      }
      if (block.output) lines.push('', '```', block.output, '```');
      if (block.result !== undefined) {
        lines.push('', '```json', JSON.stringify(block.result, null, 2), '```');
      }
      return;
    case 'diff':
      lines.push('', `**diff** ${block.change ?? 'edit'} \`${block.path}\``);
      if (block.unified) lines.push('', '```diff', block.unified, '```');
      return;
    case 'task':
      lines.push('', `**task** ${block.title ?? block.taskId} — ${block.status}`);
      if (block.output) lines.push('', '```', block.output, '```');
      return;
    case 'subagent':
      lines.push('', `**subagent** ${block.title ?? block.agentId} — ${block.status}`);
      return;
    case 'attention':
      lines.push('', `**attention** (${block.kind}) — ${block.title}`);
      if (block.outcome) lines.push('', `→ ${JSON.stringify(block.outcome)}`);
      return;
    case 'plan':
      lines.push('', `**plan**: ${block.title ?? ''}`);
      for (const step of block.steps) lines.push(`- [${step.status ?? 'pending'}] ${step.title}`);
      return;
    case 'compaction':
      lines.push('', `_compaction: ${block.status}_`);
      return;
    case 'notice':
      lines.push('', `_${block.level}: ${block.message}_`);
      return;
    case 'retry':
      lines.push('', `_retry ${block.attempt}: ${block.reason}${block.willRetry ? '' : ' (final)'}_`);
      return;
    case 'usage':
      lines.push('', `_usage: ${JSON.stringify(block)}_`);
      return;
    case 'error':
      lines.push('', `**error**: ${block.message}`);
      return;
    default:
      never(block, 'unhandled transcript block');
  }
}

/** A markdown rendering, for `sessions.export(id, 'markdown')`. */
export function toMarkdown(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    lines.push(`## ${message.role}${message.agentId ? ` (subagent ${message.agentId})` : ''}`);
    for (const block of message.blocks) appendBlockMarkdown(lines, block);
    lines.push('');
  }
  return lines.join('\n').trim();
}
