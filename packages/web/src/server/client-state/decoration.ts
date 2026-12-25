/**
 * Pure presentation helpers for client-owned session state: permission-mode
 * copy, session attention ranking, and legacy prompt-reference recovery.
 */

import type { AdapterInfo, Message as CoreMessage, PermissionMode } from '@dirijen/protocol';
import type { MessagePromptReference, PromptReference, Session as WebSession } from '@dirijen/web-sdk';
import { recoverPromptReferencesFromText } from '@dirijen/web-sdk';

const CANONICAL_MODE_COPY: Readonly<Record<string, { name: string; detail: string }>> = {
  ask: { name: 'Ask', detail: 'Ask before each action that needs approval.' },
  'accept-edits': {
    name: 'Accept edits',
    detail: 'Apply file edits without asking; ask for everything else.',
  },
  plan: { name: 'Plan', detail: 'Read-only: propose a plan and change nothing.' },
  bypass: {
    name: 'Bypass',
    detail: 'Approve everything without asking. Use only on a sandbox you trust.',
  },
};

export const ATTENTION_RANK: Readonly<Record<WebSession['state'], number>> = {
  blocked: 0,
  errored: 1,
  working: 2,
  starting: 3,
  done: 4,
  cancelled: 5,
  idle: 6,
  unknown: 7,
  exited: 8,
};

export function decorateMode(mode: PermissionMode): PermissionMode {
  const copy = Object.hasOwn(CANONICAL_MODE_COPY, mode.id) ? CANONICAL_MODE_COPY[mode.id] : undefined;
  if (!copy) return { ...mode, name: mode.name ?? mode.id };
  return {
    id: mode.id,
    name: mode.name ?? copy.name,
    detail: mode.detail ?? copy.detail,
  };
}

export function decorateAdapterInfo(info: AdapterInfo): AdapterInfo {
  return {
    ...info,
    permissions: {
      modes: info.permissions.modes.map(decorateMode),
    },
  };
}

export function toMessagePromptReference(ref: PromptReference): MessagePromptReference {
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    detail: ref.detail,
    path: ref.path,
    ...(ref.token !== '' ? { token: ref.token } : {}),
    ...(ref.range !== undefined ? { range: ref.range } : {}),
    ...(ref.context !== undefined ? { context: ref.context } : {}),
    ...(ref.snippet !== undefined ? { snippet: ref.snippet } : {}),
    ...(ref.data !== undefined ? { data: ref.data } : {}),
  };
}

export function recoverLegacyPromptBlocks(blocks: CoreMessage['blocks']): {
  readonly blocks: CoreMessage['blocks'];
  readonly references: MessagePromptReference[];
} {
  const references: MessagePromptReference[] = [];
  let changed = false;
  const nextBlocks = blocks.map((block) => {
    if (block.type !== 'text') return block;
    const recovered = recoverPromptReferencesFromText(block.text);
    if (recovered.references.length === 0) return block;
    changed = true;
    references.push(...recovered.references.map(toMessagePromptReference));
    return { ...block, text: recovered.text };
  });
  return { blocks: changed ? nextBlocks : blocks, references };
}

export function mergeMessagePromptReferences(
  existing: readonly MessagePromptReference[],
  recovered: readonly MessagePromptReference[],
): MessagePromptReference[] {
  const merged: MessagePromptReference[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const ref of [...existing, ...recovered]) {
    const key = `${ref.kind}\0${ref.path}\0${ref.name}`;
    if (ids.has(ref.id) || keys.has(key)) continue;
    ids.add(ref.id);
    keys.add(key);
    merged.push(ref);
  }
  return merged;
}
