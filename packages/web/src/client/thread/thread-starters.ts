/**
 * Declarative starter prompts shared by the new-chat home and the blank-session
 * transcript canvas, so the two surfaces can never drift. Order and copy follow
 * the FigCraft home frames (01.2, 02.1); the composer receives the prompt as a draft.
 */
export interface ThreadStarterSpec {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly prompt: string;
}

export const STARTER_PROMPTS: readonly ThreadStarterSpec[] = [
  {
    id: 'fix',
    title: 'Fix a bug',
    hint: 'Diagnose a defect and ship a fix',
    prompt:
      'Help me fix a bug. Ask what is broken, reproduce it, find the root cause, and apply a minimal fix with a test.',
  },
  {
    id: 'explain',
    title: 'Explain this code',
    hint: 'Walk through how a file works',
    prompt:
      'Explain how the code in this repository works: start from the entry points, then walk through the key modules and how they connect.',
  },
  {
    id: 'guide',
    title: 'Write a guide',
    hint: 'Draft docs for a feature',
    prompt: 'Write a clear guide for this project covering setup, the main workflows, and common pitfalls.',
  },
  {
    id: 'review',
    title: 'Review my changes',
    hint: 'Check uncommitted diffs for bugs',
    prompt:
      'Review the current uncommitted git changes and highlight any bugs, regressions, or missing tests.',
  },
];
