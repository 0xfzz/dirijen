/** What must be true of a spec before anything runs (what the manifest loader used to check). */
import type { AgentAdapter } from '../../contract/adapter.ts';
import type { AttentionSpec, StreamRule } from '../../contract/adapter-spec.ts';
import { AdapterInvalidError } from '../../core/errors.ts';

const MAX_RESUME_HEAD = 64;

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

/** C6: element 0 is a bare command name, ≤64 elements, ≤8 KiB. */
export function checkResumeArgv(adapter: AgentAdapter): void {
  const argv = adapter.resumeArgv('00000000-0000-0000-0000-000000000000');
  if (argv.length === 0 || argv.length > MAX_RESUME_HEAD) {
    throw new AdapterInvalidError(
      `adapters.${adapter.id}`,
      `resumeArgv must be 1..${MAX_RESUME_HEAD} elements`,
    );
  }
  const [head] = argv;
  if (!head || head.includes('/')) {
    throw new AdapterInvalidError(
      `adapters.${adapter.id}`,
      `resumeArgv[0] must be a bare command name, got '${head ?? ''}'`,
    );
  }
  if (argv.join(' ').length > 8192) {
    throw new AdapterInvalidError(`adapters.${adapter.id}`, 'resumeArgv exceeds 8 KiB');
  }
}

/** C11 and the id shape: the two things that must be true before anything runs. */
export function validateSpec(spec: { id: string; attention?: AttentionSpec }): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(spec.id)) {
    throw new AdapterInvalidError(
      `adapters.${spec.id}`,
      "id must be a lowercase slug — it is the binary name, lowercased (e.g. 'mytool')",
    );
  }
  const attention = spec.attention;
  if (attention && !attention.structured && attention.onNoAnswer === undefined) {
    throw new AdapterInvalidError(
      `adapters.${spec.id}.attention.onNoAnswer`,
      'required when attention.structured is false — a harness that cannot ask must deny or pre-authorise',
    );
  }
}
