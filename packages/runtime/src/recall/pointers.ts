/**
 * Recall pointer resolution and explicit-session fallback formatting.
 */
import type { PromptContextReference, Session, ViewPointer } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol/prompt-block';
import type { CompiledTranscript } from '../views/ir.ts';
import { pointerForNode } from '../views/pointers.ts';
import {
  type RecallInstructions,
  renderCommandForSession,
  resolveRecallInstructions,
} from './instructions.ts';
import { escapeUntrusted } from './query.ts';

export function pointerForSnippet(
  compiled: CompiledTranscript,
  seq: number,
  excerpt: string,
): {
  pointer?: ViewPointer;
  blockType?: string;
  line?: number;
  blockRange?: { startLine: number; endLine: number };
  role?: string;
} {
  const cleaned = excerpt.replace(/^…|…$/g, '').trim();
  const probe = cleaned.slice(0, Math.min(cleaned.length, 40)).toLowerCase();
  if (probe.length > 0) {
    for (const node of compiled.nodes) {
      if (!node.searchable || node.content.length === 0) continue;
      const hitIndex = node.content.findIndex((line) => line.toLowerCase().includes(probe));
      if (hitIndex >= 0 && node.startLine !== undefined) {
        const pointer = pointerForNode(compiled, node);
        return {
          ...(pointer !== undefined ? { pointer } : {}),
          blockType: node.type,
          ...(node.role !== undefined ? { role: node.role } : {}),
          line: node.startLine + 1 + hitIndex,
          ...(pointer !== undefined
            ? { blockRange: { startLine: pointer.startLine, endLine: pointer.endLine } }
            : {}),
        };
      }
    }
  }
  let best: (typeof compiled.nodes)[number] | undefined;
  for (const node of compiled.nodes) {
    if (!node.searchable || node.startLine === undefined) continue;
    if (node.seq !== undefined && node.seq <= seq) {
      if (best === undefined || (best.seq ?? 0) <= node.seq) best = node;
    }
  }
  if (best === undefined) return {};
  const pointer = pointerForNode(compiled, best);
  return {
    ...(pointer !== undefined ? { pointer } : {}),
    blockType: best.type,
    ...(best.role !== undefined ? { role: best.role } : {}),
    ...(best.startLine !== undefined ? { line: best.startLine + 1 } : {}),
    ...(pointer !== undefined
      ? { blockRange: { startLine: pointer.startLine, endLine: pointer.endLine } }
      : {}),
  };
}

export function buildExplicitFallbackContext(
  getSession: (id: string) => Session | undefined,
  refs: readonly PromptContextReference[],
  alreadyIncludedIds: ReadonlySet<string>,
  instructions?: RecallInstructions,
): string | undefined {
  const resolved = resolveRecallInstructions(instructions);
  const block = createDirijenBlockPrompt('recalled_sessions', {
    note: resolved.notes.fallback,
  });
  for (const ref of refs) {
    if (alreadyIncludedIds.has(ref.sessionId)) continue;
    const target = getSession(ref.sessionId);
    const adapterId = target?.adapterId ?? ref.adapterId ?? 'unknown';
    const cwd = target?.cwd;
    const title = target?.title ?? ref.title ?? '(untitled)';
    const nativeId = target?.nativeId ?? null;
    const date = target !== undefined ? new Date(target.updatedAt).toISOString().slice(0, 10) : undefined;
    const meta = [
      `session ${ref.sessionId}`,
      escapeUntrusted(adapterId),
      ...(date !== undefined ? [date] : []),
      ...(cwd !== undefined ? [`cwd ${escapeUntrusted(cwd)}`] : []),
      ...(nativeId !== null ? [`native ${escapeUntrusted(nativeId)}`] : []),
    ].join(' | ');
    const sessionAttrs: Record<string, string> = {
      id: ref.sessionId,
      adapter: adapterId,
    };
    if (date !== undefined) sessionAttrs['date'] = date;
    if (cwd !== undefined) sessionAttrs['cwd'] = cwd;
    if (nativeId !== null) sessionAttrs['native'] = nativeId;
    createDirijenCustomBlock(block, 'session', {
      attributes: sessionAttrs,
      body: [
        `[${meta}]`,
        `  title: ${escapeUntrusted(title)}`,
        '  REFERENCED SESSION: the user explicitly referenced this session in the prompt via @session mention, but no transcript digest was attached automatically.',
        `  Use ${resolved.viewTool}({sessionId: "${escapeUntrusted(ref.sessionId)}", view: "brief"}) or run \`${renderCommandForSession(resolved.briefCommand, escapeUntrusted(ref.sessionId))}\` to inspect it.`,
      ].join('\n'),
    });
  }
  if (block.children.length === 0) return undefined;
  return block.render();
}
