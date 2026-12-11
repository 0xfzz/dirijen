/**
 * Declarative starter prompts shared by the onboarding subpanel and the
 * blank-session transcript canvas, so the two surfaces can never drift.
 * Ranked purely from live git state: a dirty tree floats the diff review
 * first, with the real count in its label.
 */
export interface ThreadStarterSpec {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly prompt: string;
}

export const STARTER_PROMPTS: readonly ThreadStarterSpec[] = [
  {
    id: 'explore',
    title: 'Map this repository',
    hint: 'Architecture, entry points, and test commands',
    prompt:
      'Inspect this repository and summarize its architecture, key modules, and how to build and run tests.',
  },
  {
    id: 'diff',
    title: 'Review local changes',
    hint: 'Check uncommitted diffs for bugs or edge cases',
    prompt:
      'Review the current uncommitted git changes and highlight any bugs, regressions, or missing tests.',
  },
  {
    id: 'tests',
    title: 'Diagnose failing checks',
    hint: 'Run tests or typechecks and trace root causes',
    prompt: 'Run the relevant test and check suite, diagnose any failures, and propose or apply a clean fix.',
  },
  {
    id: 'recent',
    title: 'Catch up on recent commits',
    hint: 'Summarize recent history and open work',
    prompt:
      'Inspect recent git commits and summarize what changed recently along with any pending follow-ups.',
  },
];

export interface ThreadStarterRankInput {
  readonly dirtyCount?: number | undefined;
}

/** Orders starters for the current tree state and localizes the diff title. */
export function rankThreadStarters(
  input: ThreadStarterRankInput = {},
  limit = STARTER_PROMPTS.length,
): readonly ThreadStarterSpec[] {
  const dirtyCount = input.dirtyCount ?? 0;
  const localized = STARTER_PROMPTS.map((starter) =>
    starter.id === 'diff' && dirtyCount > 0
      ? {
          ...starter,
          title: `Review ${dirtyCount} uncommitted change${dirtyCount === 1 ? '' : 's'}`,
        }
      : starter,
  );
  if (dirtyCount <= 0) return localized.slice(0, limit);
  const diffFirst = localized.filter((starter) => starter.id === 'diff');
  const rest = localized.filter((starter) => starter.id !== 'diff');
  return [...diffFirst, ...rest].slice(0, limit);
}
