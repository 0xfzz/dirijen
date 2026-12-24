/**
 * DIRECT — exercises `packages/exec/src/adapters/common/validate.ts`
 * (`checkRules`), the static guard every `defineExecAdapter` spec passes
 * before launch.
 *
 * State: `scenario` selects one representative rule list shape.
 * Bounds: literal scenario enum; each fixture is a fixed rule table of at most
 * three entries.
 * No constraints or symmetry reductions.
 * Properties: an unconditional non-drop rule followed by any later non-drop rule
 * is rejected with the 1-based rule index and the later event in the message;
 * later drop rules are ignored when looking for the unreachable rule; an
 * unconditional non-drop rule in last position is accepted; an unconditional
 * `drop` is allowed as an intentional catch-all; predicate rules (even always
 * true/false callbacks) are not statically rejected; empty tables are accepted.
 * Exclusions: rule predicate behavior at runtime (`compile-rules.tla.ts` and
 * adapter models), spec validation in `validateSpec` (harness-kit model), error
 * class construction details (`AdapterInvalidError`).
 *
 * @covers packages/exec/src/adapters/common/validate.ts
 */
import { checkRules } from '../src/adapters/common/validate.ts';
import type { StreamRule } from '../src/spec.ts';

type Scenario =
  | 'empty'
  | 'predicated_only'
  | 'unconditional_middle_rejected'
  | 'unconditional_last_allowed'
  | 'drops_after_unconditional_ignored'
  | 'unconditional_drop_allowed'
  | 'predicated_always_true_not_static'
  | 'first_unconditional_index_message'
  | 'unconditional_before_drop_then_rule';

let scenario: Scenario = 'empty';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const checkOutcome = (rules: StreamRule[]): { threw: boolean; message: string; where: string } => {
  try {
    checkRules(rules, 'adapters.demo');
    return { threw: false, message: '', where: 'adapters.demo' };
  } catch (error) {
    return {
      threw: true,
      message: error instanceof Error ? error.message : String(error),
      where: 'adapters.demo',
    };
  }
};

export const validateRulesHold = () => {
  if (scenario === 'empty') return !checkOutcome([]).threw;
  if (scenario === 'predicated_only') {
    return !checkOutcome([
      { event: 'text.delta', when: (l) => l['type'] === 'a', set: {} },
      { event: 'turn.completed', when: (l) => l['type'] === 'b', set: {} },
    ]).threw;
  }
  if (scenario === 'unconditional_middle_rejected') {
    const out = checkOutcome([
      { event: 'text.delta', when: (l) => l['type'] === 'a', set: {} },
      { event: 'raw', set: {} },
      { event: 'turn.completed', set: {} },
    ]);
    return (
      out.threw &&
      out.message.includes('adapters.demo.rules[1]') &&
      out.message.includes("rule 'turn.completed' is unreachable") &&
      out.message.includes("rules[1] ('raw') has no `when`")
    );
  }
  if (scenario === 'unconditional_last_allowed') {
    return !checkOutcome([{ event: 'text.delta', when: (l) => l['type'] === 'a', set: {} }, { event: 'raw' }])
      .threw;
  }
  if (scenario === 'drops_after_unconditional_ignored') {
    return !checkOutcome([{ event: 'text.delta' }, { event: 'drop' }, { event: 'drop' }]).threw;
  }
  if (scenario === 'unconditional_drop_allowed') {
    return !checkOutcome([
      { event: 'drop' },
      { event: 'text.delta', when: (l) => l['type'] === 'a', set: {} },
    ]).threw;
  }
  if (scenario === 'predicated_always_true_not_static') {
    return !checkOutcome([
      { event: 'text.delta', when: () => true, set: {} },
      { event: 'turn.completed', when: () => true, set: {} },
    ]).threw;
  }
  if (scenario === 'first_unconditional_index_message') {
    const out = checkOutcome([{ event: 'raw' }, { event: 'text.delta' }, { event: 'turn.completed' }]);
    return (
      out.threw &&
      out.message.includes('adapters.demo.rules[0]') &&
      out.message.includes("rule 'text.delta' is unreachable") &&
      out.message.includes("rules[0] ('raw') has no `when`")
    );
  }
  const out = checkOutcome([
    { event: 'text.delta' },
    { event: 'drop' },
    { event: 'turn.completed', when: (l) => l['type'] === 'done', set: {} },
  ]);
  return (
    out.threw &&
    out.message.includes('adapters.demo.rules[0]') &&
    out.message.includes("rule 'turn.completed' is unreachable") &&
    out.message.includes("rules[0] ('text.delta') has no `when`")
  );
};
