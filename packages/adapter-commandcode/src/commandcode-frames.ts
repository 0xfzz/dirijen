/** Text helpers shared by Command Code's `session/update` markers. */
import { obj } from '@dirijen/harness-kit';

/** Join ACP tool-call content blocks that carry text. */
export function textFromContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    const block = obj(item);
    if (!block) continue;
    if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'] !== '') {
      parts.push(block['text']);
      continue;
    }
    if (block['type'] === 'content') {
      const inner = obj(block['content']);
      if (inner?.['type'] === 'text' && typeof inner['text'] === 'string' && inner['text'] !== '') {
        parts.push(inner['text']);
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/** The text a tool-call/update frame carries, in ACP content or `rawOutput`. */
export function textFromUpdate(update: Record<string, unknown>): string | undefined {
  const content = textFromContent(update['content']);
  if (content !== undefined) return content;
  const raw = update['rawOutput'];
  if (typeof raw === 'string') return raw === '' ? undefined : raw;
  const record = obj(raw);
  if (!record) return undefined;
  for (const key of ['output', 'stdout', 'stderr', 'error', 'text', 'message', 'result']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}
