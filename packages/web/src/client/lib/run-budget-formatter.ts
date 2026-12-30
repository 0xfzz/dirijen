/**
 * Journal formatter for `run.budget`: a run reaching its spend limit, a limit
 * that cannot be enforced, and an operator changing one. The host writes the
 * sentence, so it is shown as it is.
 */
import type { CoordinationEventFormatterCore } from '../coordination/registry-core.ts';

const TITLES: Readonly<Record<string, string>> = {
  exhausted: 'Run budget reached',
  unenforced: 'Run budget not fully enforced',
  updated: 'Run budget changed',
};

export const RUN_BUDGET_FORMATTER = {
  id: 'run.budget',
  category: 'lifecycle',
  match: (type: string) => type === 'run.budget',
  title: ({ data }) => TITLES[String(data['status'])] ?? 'Run budget',
  summary: ({ data }) => (typeof data['message'] === 'string' ? data['message'] : undefined),
  tone: 'warning',
} as const satisfies CoordinationEventFormatterCore;
