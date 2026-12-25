/**
 * Single owner of the thought-config-option ⇄ session effort mapping:
 * reducer config reports, generic `setConfig(thought)`, and `setEffort`.
 */
import type { ConfigOption, EffortLevel, Session } from '@dirijen/protocol';

export const THOUGHT_CONFIG_CATEGORY = 'thought' as const;

export function findThoughtOption(options: readonly ConfigOption[] | undefined): ConfigOption | undefined {
  return options?.find((option) => option.category === THOUGHT_CONFIG_CATEGORY);
}

/** Project the harness's thought option onto the session's effort fields. */
export function projectThoughtConfig(
  session: Pick<Session, 'availableEfforts' | 'activeEffort'>,
  options: readonly ConfigOption[] | undefined,
): void {
  const thought = findThoughtOption(options);
  if (thought?.type === 'select') {
    session.availableEfforts = (thought.choices ?? []).map(
      (choice): EffortLevel => ({
        id: choice.value,
        ...(choice.name !== choice.value ? { name: choice.name } : {}),
      }),
    );
  } else if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
    session.availableEfforts = [{ id: thought.current }];
  } else {
    session.availableEfforts = [];
  }
  if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
    session.activeEffort = thought.current;
  } else {
    delete session.activeEffort;
  }
}

/**
 * Mirror an effort selection into the harness's thought config option, so a
 * client reading either representation sees the same current value. Clearing
 * (`null`) leaves the option's current value alone — that is the harness's own
 * report, default included.
 */
export function mirrorEffortToThoughtConfig(
  session: Pick<Session, 'configOptions'>,
  effort: string | null,
): void {
  if (effort === null) return;
  const thought = findThoughtOption(session.configOptions);
  if (thought !== undefined) thought.current = effort;
}

/**
 * Generic `setConfig(thought)` selection: the option's value IS the effort
 * selection in the harness's vocabulary; update the first-class fields too.
 */
export function applyThoughtConfigSelection(session: Session, value: string, optionId?: string): void {
  const options = session.configOptions ?? [];
  const thought =
    (optionId !== undefined ? options.find((option) => option.id === optionId) : undefined) ??
    findThoughtOption(options);
  if (thought !== undefined && thought.category === THOUGHT_CONFIG_CATEGORY) thought.current = value;
  session.effort = value;
  session.activeEffort = value;
}

/** Does an effort selection still belong to the known levels (or unknown list)? */
export function isEffortUsable(
  effort: string | undefined,
  knownLevels: readonly EffortLevel[],
): effort is string {
  return (
    effort !== undefined && (knownLevels.length === 0 || knownLevels.some((level) => level.id === effort))
  );
}
