/** What must be true of an exec spec before anything runs. */
import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import type { StreamRule } from '../../spec.ts';

/**
 * Reject a spec whose rules can never fire.
 *
 * `rules` is first-match-wins, so a rule with no `when` swallows everything after
 * it. With functions there is no textual predicate to compare, so this catches the
 * one case that is provable — an unconditional rule that is not `drop` and is not
 * last. Every other mapping bug is caught by the fixture tests instead.
 */
export function checkRules(rules: StreamRule[], where: string): void {
  rules.forEach((rule, i) => {
    if (rule.when) return;
    if (rule.event === 'drop') return;
    const later = rules.slice(i + 1).filter((r) => r.event !== 'drop');
    if (later.length > 0) {
      throw new AdapterInvalidError(
        `${where}.rules[${i + 1}]`,
        `rule '${later[0]?.event}' is unreachable: rules[${i}] ('${rule.event}') has no \`when\`, ` +
          'so it matches every line. Put the narrower rule first.',
      );
    }
  });
}
