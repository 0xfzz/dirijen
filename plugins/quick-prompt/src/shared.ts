import { type ComposerSlotContext, isRecord, parseComposerSlotContext } from '@dirijen/web-sdk';

export const PLUGIN_ID = 'quick-prompt';

export type QuickPromptAction = 'insert' | 'send';

export interface QuickPromptItem {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly action: QuickPromptAction;
  readonly workspaceId?: string | undefined;
}

export const QUICK_PROMPT_LIMITS = {
  maxPrompts: 30,
  maxLabelLength: 48,
  maxPromptLength: 8000,
} as const;

export const MAX_QUICK_PROMPTS = QUICK_PROMPT_LIMITS.maxPrompts;
export const MAX_LABEL_LENGTH = QUICK_PROMPT_LIMITS.maxLabelLength;
export const MAX_PROMPT_LENGTH = QUICK_PROMPT_LIMITS.maxPromptLength;

export type { ComposerSlotContext };

/** Decode the host's `composer.tray` / composer slot payload through the shared decoder. */
export function readComposerSlotContext(raw: unknown): ComposerSlotContext {
  return parseComposerSlotContext(raw);
}

export const DEFAULT_QUICK_PROMPTS: readonly QuickPromptItem[] = [
  {
    id: 'qp-continue',
    label: 'Continue',
    prompt: 'Continue with the next step.',
    action: 'insert',
  },
  {
    id: 'qp-tests',
    label: 'Run tests',
    prompt: 'Run the relevant tests and checks and fix any failures.',
    action: 'insert',
  },
  {
    id: 'qp-summarize',
    label: 'Summarize changes',
    prompt: 'Summarize the changes made so far and list what remains.',
    action: 'insert',
  },
];

/**
 * Normalize an untrusted array of quick-prompt items into valid entries,
 * deduplicating ids cleanly and capping lengths.
 */
export function normalizeQuickPrompts(raw: unknown): QuickPromptItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: QuickPromptItem[] = [];

  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const rawLabel =
      typeof entry['label'] === 'string' ? entry['label'].trim().slice(0, MAX_LABEL_LENGTH) : '';
    const rawPrompt =
      typeof entry['prompt'] === 'string' ? entry['prompt'].trim().slice(0, MAX_PROMPT_LENGTH) : '';
    if (rawLabel === '' || rawPrompt === '') continue;

    const rawId = typeof entry['id'] === 'string' ? entry['id'].trim() : '';
    const baseId = rawId !== '' ? rawId.slice(0, 64) : `qp-${out.length + 1}`;
    let uniqueId = baseId;
    let suffix = 2;
    while (seen.has(uniqueId)) {
      uniqueId = `${baseId}-${suffix++}`;
    }
    seen.add(uniqueId);

    const action: QuickPromptAction = entry['action'] === 'send' ? 'send' : 'insert';
    const rawWorkspaceId = typeof entry['workspaceId'] === 'string' ? entry['workspaceId'].trim() : '';

    out.push({
      id: uniqueId,
      label: rawLabel,
      prompt: rawPrompt,
      action,
      ...(rawWorkspaceId !== '' ? { workspaceId: rawWorkspaceId } : {}),
    });

    if (out.length >= MAX_QUICK_PROMPTS) break;
  }

  return out;
}

/**
 * Decode stored quick-prompt lists from either the flat array shape
 * (`QuickPromptItem[]`) or the legacy server-backed wrapper (`{ items: QuickPromptItem[] }`).
 */
export function resolveStoredQuickPrompts(raw: unknown): QuickPromptItem[] | undefined {
  if (Array.isArray(raw)) return normalizeQuickPrompts(raw);
  if (isRecord(raw) && Array.isArray(raw['items'])) return normalizeQuickPrompts(raw['items']);
  return undefined;
}

/** Return global quick prompts plus entries scoped to `workspaceId`. */
export function filterQuickPromptsForWorkspace(
  items: readonly QuickPromptItem[],
  workspaceId: string | undefined,
): QuickPromptItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (item) =>
      item.workspaceId === undefined || (workspaceId !== undefined && item.workspaceId === workspaceId),
  );
}
