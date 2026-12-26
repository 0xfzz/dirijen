/**
 * Markdown rendering for projected transcripts (`GET /api/sessions/:id/export?format=markdown`).
 */

import type { Message, ToolContent } from '@dirijen/protocol';
import { createExtensionPoint, type PluginLayer } from '@dirijen/web-sdk';

type Block = Message['blocks'][number];

export type BlockMarkdownFormatter<T extends Block = Block> = (lines: string[], block: T) => void;

export const transcriptMarkdownExtensionPoint = createExtensionPoint<{
  readonly type: string;
  readonly format: BlockMarkdownFormatter;
}>({
  id: 'transcript.markdownFormatter',
  capability: ['display:translate', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
});

export function registerBlockFormatter<K extends Block['type']>(
  type: K,
  formatter: BlockMarkdownFormatter<Extract<Block, { type: K }>>,
  options?: { readonly layer?: PluginLayer; readonly priority?: number; readonly pluginId?: string },
): () => void;
export function registerBlockFormatter(
  type: string,
  formatter: (lines: string[], block: Record<string, unknown>) => void,
  options?: { readonly layer?: PluginLayer; readonly priority?: number; readonly pluginId?: string },
): () => void;
export function registerBlockFormatter(
  type: string,
  formatter:
    | ((lines: string[], block: never) => void)
    | ((lines: string[], block: Record<string, unknown>) => void),
  options?: { readonly layer?: PluginLayer; readonly priority?: number; readonly pluginId?: string },
): () => void {
  return transcriptMarkdownExtensionPoint.contribute({
    id: type,
    pluginId: options?.pluginId ?? 'host',
    layer: options?.layer ?? 'builtin',
    priority: options?.priority ?? 0,
    spec: {
      type,
      format: formatter as BlockMarkdownFormatter,
    },
  });
}

registerBlockFormatter('text', (lines, block) => {
  lines.push('', block.text);
});

registerBlockFormatter('thinking', (lines, block) => {
  lines.push('', '<details><summary>thinking</summary>', '', block.text, '', '</details>');
});

function markdownSafeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    if (/^data:([^;,]+)?(?:;base64)?,/i.test(value)) return '[inline media omitted]';
    if (value.length >= 512 && /^[A-Za-z0-9+/=\r\n]{512,}$/.test(value)) return '[base64 omitted]';
    if (value.includes('data:image/')) {
      return value.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]{16,}/gi, '[inline media omitted]');
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(markdownSafeValue);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    out[key] = markdownSafeValue(item);
  }
  return out;
}

function formatContentItems(lines: string[], content: readonly ToolContent[]): void {
  for (const item of content) {
    if (item.type === 'media') {
      const label = item.name ?? item.mediaId.slice(0, 12);
      const dims =
        item.width !== undefined && item.height !== undefined ? ` ${item.width}×${item.height}` : '';
      const size = item.bytes !== undefined ? ` ${Math.ceil(item.bytes / 1024)} KiB` : '';
      lines.push('', `![${label}](/api/media/${item.mediaId})`);
      lines.push('', `_media: ${label} — ${item.mediaType}${dims}${size} · /api/media/${item.mediaId}_`);
      continue;
    }
    if (item.type === 'text') {
      if (item.label !== undefined && item.label !== '') lines.push('', `_${item.label}_`);
      lines.push('', '```', item.text, '```');
      continue;
    }
    if (item.type === 'markdown') {
      if (item.label !== undefined && item.label !== '') lines.push('', `_${item.label}_`);
      lines.push('', item.markdown);
      continue;
    }
    if (item.type === 'code') {
      const heading = item.label ?? item.filename;
      if (heading !== undefined && heading !== '') lines.push('', `_${heading}_`);
      lines.push('', `\`\`\`${item.language ?? ''}`, item.code, '```');
      continue;
    }
    if (item.type === 'checklist') {
      if (item.label !== undefined && item.label !== '') lines.push('', `_${item.label}_`);
      lines.push('');
      for (const entry of item.items) {
        const mark = entry.status === 'done' ? 'x' : entry.status === 'skipped' ? '-' : ' ';
        const suffix = entry.detail !== undefined && entry.detail !== '' ? ` — ${entry.detail}` : '';
        lines.push(`- [${mark}] ${entry.label}${suffix}`);
      }
      continue;
    }
    if (item.type === 'table') {
      if (item.label !== undefined && item.label !== '') lines.push('', `_${item.label}_`);
      if (item.columns.length > 0) {
        const escapeCell = (cell: string): string => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
        lines.push('', `| ${item.columns.map(escapeCell).join(' | ')} |`);
        lines.push(`| ${item.columns.map(() => '---').join(' | ')} |`);
        for (const row of item.rows) {
          lines.push(`| ${row.map(escapeCell).join(' | ')} |`);
        }
      }
      continue;
    }
    if (item.type === 'diff' && item.change.unified !== undefined) {
      lines.push('', `\`\`\`diff`, item.change.unified, '```');
    }
  }
}

registerBlockFormatter('tool_call', (lines, block) => {
  if (block.activity !== undefined) {
    const label = block.activity.label ?? block.activity.operation;
    lines.push('', `**tool** \`${label}\` — ${block.status}`);
    if (block.activity.subject !== undefined) {
      const subject = block.activity.subject;
      if (subject.type === 'file') lines.push('', `- file: \`${subject.path}\``);
      else if (subject.type === 'files')
        lines.push('', `- files: ${subject.paths.map((p) => `\`${p}\``).join(', ')}`);
      else if (subject.type === 'command') lines.push('', `- command: \`${subject.command}\``);
      else if (subject.type === 'search') lines.push('', `- search: \`${subject.query}\``);
      else if (subject.type === 'url') lines.push('', `- url: ${subject.url}`);
      else if (subject.type === 'question') lines.push('', `- question: ${subject.question}`);
      else if (subject.type === 'agent') lines.push('', `- agent: ${subject.title ?? subject.agentId ?? ''}`);
      else if (subject.type === 'text') lines.push('', `- ${subject.text}`);
    }
    for (const fact of block.activity.facts ?? []) lines.push(`- ${fact.label}: ${fact.value}`);
    const hasSubject = block.activity.subject !== undefined && block.activity.subject.type !== 'none';
    const effectiveInput = block.activity.input ?? block.input;
    if (
      effectiveInput !== undefined &&
      (block.activity.operation === 'mcp' || block.activity.operation === 'other' || !hasSubject)
    ) {
      lines.push('', '```json', JSON.stringify(markdownSafeValue(effectiveInput), null, 2), '```');
    }
    for (const change of block.activity.changes ?? []) {
      lines.push('', `**diff** ${change.change} \`${change.path}\``);
      if (change.unified !== undefined) lines.push('', '```diff', change.unified, '```');
    }
    if (block.activity.content !== undefined) formatContentItems(lines, block.activity.content);
    if (block.activity.error !== undefined) lines.push('', '```', block.activity.error, '```');
    return;
  }
  lines.push('', `**tool** \`${block.name}\` — ${block.status}`);
  if (block.input !== undefined) {
    lines.push('', '```json', JSON.stringify(markdownSafeValue(block.input), null, 2), '```');
  }
  if (block.output) lines.push('', '```', markdownSafeValue(block.output) as string, '```');
  if (block.result !== undefined) {
    lines.push('', '```json', JSON.stringify(markdownSafeValue(block.result), null, 2), '```');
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
  // Token figures for this reading, as structured key/value pairs — the export
  // is a record, so exact numbers beat a raw JSON dump of the block shape.
  const { type: _type, ...fields } = block;
  const summary = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => `${field}: ${String(value)}`)
    .join(' · ');
  lines.push('', `_usage: ${summary === '' ? 'no figures reported' : summary}_`);
});

registerBlockFormatter('error', (lines, block) => {
  lines.push('', `**error**: ${block.message}`);
});

function appendBlockMarkdown(lines: string[], block: Block): void {
  const contribution = transcriptMarkdownExtensionPoint.find(block.type);
  if (contribution !== undefined) {
    contribution.spec.format(lines, block);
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
