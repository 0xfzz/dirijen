/**
 * Removes the context Dirijen put in front of a prompt from replayed harness
 * history. A harness stores the prompt exactly as it was sent; the person only
 * typed the part after those blocks.
 */
import type { Message } from '@dirijen/protocol';

/** Blocks the person never wrote. Wake-ups, results and review blocks are turns of their own. */
const INJECTED_TAGS: ReadonlySet<string> = new Set([
  'dirijen_skills',
  'dirijen_skill',
  'dirijen_recall_instructions',
  'dirijen_recalled_sessions',
  'dirijen_referenced_context',
  'dirijen_attachment',
  'dirijen_plugin_mentions',
  'dirijen_plugin_index',
  'dirijen_recipe_mention',
  'dirijen_coordination_mentions',
  'dirijen_delegation_handover',
]);

const OPEN_TAG_RE = /^\s*<(dirijen_[a-z_]+)(?:\s[^<>]*)?>/;

/** Length of the block `text` starts with, or 0 when it is not closed. */
function blockLength(text: string, head: string, tag: string): number {
  if (head.endsWith('/>')) return head.length;
  // A skill body is raw Markdown, so only a closing tag on its own line ends it.
  const close = tag === 'dirijen_skill' ? `\n</${tag}>` : `</${tag}>`;
  const at = text.indexOf(close, head.length);
  return at < 0 ? 0 : at + close.length;
}

export function stripInjectedContext(text: string): string {
  let rest = text;
  let removed = false;
  const kept: string[] = [];
  for (let open = OPEN_TAG_RE.exec(rest); open !== null; open = OPEN_TAG_RE.exec(rest)) {
    const [head, tag = ''] = open;
    const length = blockLength(rest, head, tag);
    if (length === 0) break;
    if (INJECTED_TAGS.has(tag)) removed = true;
    else kept.push(rest.slice(0, length).trim());
    rest = rest.slice(length);
  }
  if (!removed) return text;
  const visible = [...kept, rest.trimStart()].filter((part) => part !== '').join('\n\n');
  // Never blank a turn: with nothing else to show, the original is the honest record.
  return visible === '' ? text : visible;
}

/** `stripInjectedContext` for the text of a replayed user turn. */
export function withoutInjectedContext(message: Message): Message {
  if (message.role !== 'user') return message;
  let changed = false;
  const blocks = message.blocks.map((block) => {
    if (block.type !== 'text') return block;
    const text = stripInjectedContext(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? { ...message, blocks } : message;
}
