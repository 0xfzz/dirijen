/**
 * Property-based invariants for the policy engine (ch. 9 §9.6).
 *
 * `policy.test.ts` pins hand-picked examples; these properties quantify over
 * generated rule sets and intents. The load-bearing claims are the security
 * ones from the module header: conflict resolution is most-restrictive-wins
 * regardless of rule order, a wildcard allow can never stretch over a compound
 * command or an escaping path, and nothing matches by default.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { PolicyIntent } from '../src/contract/api.ts';
import type { AttentionOption, AttentionOptionKind, AttentionRequest } from '../src/contract/attention.ts';
import { ATTENTION_OPTION_KINDS } from '../src/contract/attention.ts';
import {
  bindOutcome,
  createPolicy,
  globToRegExp,
  isCompoundCommand,
  isEscapingPath,
  POLICY_ACTIONS,
  type PolicyAction,
  type PolicyMatch,
} from '../src/core/policy.ts';

interface RawRule {
  match: PolicyMatch;
  action: PolicyAction;
}

/** Chars with no glob meaning and no line terminators, so `.` in a glob matches them. */
const SAFE_CHARS = [
  'a',
  'b',
  'c',
  'x',
  '0',
  ' ',
  '/',
  '.',
  '-',
  '_',
  '+',
  '$',
  '^',
  '(',
  ')',
  '|',
  '[',
  ']',
  '\\',
] as const;

const word = (maxLength = 8): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...SAFE_CHARS), { minLength: 0, maxLength }).map((chars) => chars.join(''));

const optional = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> =>
  fc.oneof(fc.constant(undefined), arb);

/** Drop `undefined` fields: the engine coerces present keys, so absence must be real absence. */
function toMatch(values: Record<keyof PolicyMatch, string | undefined>): PolicyMatch {
  const match: PolicyMatch = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) match[key as keyof PolicyMatch] = value;
  }
  return match;
}

const AGENTS = ['alpha', 'beta', 'gamma'] as const;
const TOOLS = ['Bash', 'Edit', 'Read'] as const;
const COMMANDS = ['git status', 'git push', 'ls -la', 'rm -rf /tmp/x', 'npm test'] as const;
const PATHS = ['src/a.ts', 'src/b/c.ts', 'README.md', '/tmp/x'] as const;

const matchArb: fc.Arbitrary<PolicyMatch> = fc
  .tuple(
    optional(fc.constantFrom(...AGENTS, '')),
    optional(fc.constantFrom('permission', 'question', 'limit')),
    optional(fc.constantFrom(...TOOLS)),
    optional(fc.constantFrom(...COMMANDS, 'git *', 'rm -rf *', '*', 'git ?tatus', '')),
    optional(fc.constantFrom(...PATHS, 'src/*', '*', '')),
    optional(fc.constantFrom('s1', 's2')),
  )
  .map(([agent, kind, tool, command, path, sessionId]) =>
    toMatch({ agent, kind, tool, command, path, sessionId }),
  );

const intentArb: fc.Arbitrary<PolicyIntent> = fc
  .tuple(
    optional(fc.constantFrom(...AGENTS)),
    optional(fc.constantFrom('permission', 'question', 'limit')),
    optional(fc.constantFrom(...TOOLS)),
    optional(fc.constantFrom(...COMMANDS)),
    optional(fc.constantFrom(...PATHS)),
    optional(fc.constantFrom('s1', 's2')),
  )
  .map(([agent, kind, tool, command, path, sessionId]) => ({
    agent,
    kind,
    tool,
    command,
    path,
    sessionId,
  }));

const ruleArb: fc.Arbitrary<RawRule> = fc.record({
  action: fc.constantFrom(...POLICY_ACTIONS),
  match: matchArb,
});

const explain = (rules: readonly RawRule[], intent: PolicyIntent) => {
  const policy = createPolicy();
  policy.add([...rules]);
  return policy.explain(intent);
};

test('property: a literal glob matches exactly itself and nothing else', () => {
  fc.assert(
    fc.property(word(), word(), (pattern, candidate) => {
      fc.pre(candidate !== pattern);
      const regex = globToRegExp(pattern);
      assert.equal(regex.test(pattern), true);
      assert.equal(regex.test(candidate), false);
    }),
  );
});

test('property: `*` spans any run, `?` spans exactly one char', () => {
  fc.assert(
    fc.property(word(), word(), word(), (prefix, middle, suffix) => {
      assert.equal(globToRegExp(`${prefix}*${suffix}`).test(`${prefix}${middle}${suffix}`), true);
    }),
  );
  fc.assert(
    fc.property(
      fc.constantFrom(...SAFE_CHARS),
      fc.constantFrom(...SAFE_CHARS),
      fc.constantFrom(...SAFE_CHARS),
      (left, mid, right) => {
        const regex = globToRegExp(`${left}?${right}`);
        assert.equal(regex.test(`${left}${mid}${right}`), true);
        assert.equal(regex.test(`${left}${right}`), false);
        assert.equal(regex.test(`${left}${mid}${mid}${right}`), false);
      },
    ),
  );
});

test('property: the winning action does not depend on rule order', () => {
  fc.assert(
    fc.property(
      fc.array(ruleArb, { maxLength: 8 }),
      intentArb,
      fc.nat({ max: 8 }),
      (rules, intent, shift) => {
        const expected = explain(rules, intent).action;
        assert.equal(explain([...rules].reverse(), intent).action, expected);
        if (rules.length > 0) {
          const cut = shift % rules.length;
          const rotated = [...rules.slice(cut), ...rules.slice(0, cut)];
          assert.equal(explain(rotated, intent).action, expected);
        }
      },
    ),
  );
});

test('property: an exact deny beats a blanket allow wherever each sits', () => {
  const fullIntentArb = fc.record({
    sessionId: fc.constantFrom('s1', 's2'),
    agent: fc.constantFrom(...AGENTS),
    kind: fc.constantFrom('permission', 'question', 'limit'),
    tool: fc.constantFrom(...TOOLS),
    command: fc.constantFrom(...COMMANDS),
    path: fc.constantFrom(...PATHS),
  });
  // Noise rules never match (agent outside the intent pool), so only the
  // exact deny and the blanket allow are in contention.
  const noiseArb = fc
    .record({ action: fc.constantFrom(...POLICY_ACTIONS) })
    .map((rule): RawRule => ({ match: { agent: 'ghost' }, action: rule.action }));

  fc.assert(
    fc.property(
      fullIntentArb,
      fc.constantFrom<PolicyAction>('reject_once', 'reject_always', 'abort'),
      fc.constantFrom<PolicyAction>('allow_once', 'allow_always'),
      fc.array(noiseArb, { maxLength: 3 }),
      fc.array(noiseArb, { maxLength: 3 }),
      (intent, denyAction, allowAction, before, after) => {
        const rules: RawRule[] = [
          ...before,
          { match: { ...intent }, action: denyAction },
          ...after,
          { match: {}, action: allowAction },
        ];
        assert.equal(explain(rules, intent).action, denyAction);
      },
    ),
  );
});

test('property: an empty policy denies every intent', () => {
  fc.assert(
    fc.property(intentArb, (intent) => {
      const decision = createPolicy().explain(intent);
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
  );
});

const compoundCharArb = fc.constantFrom(';', '&', '|', '`', '$', '<', '>', '\n', '\r', '\\');
const compoundCommandArb = fc
  .tuple(fc.constantFrom('git ', 'npm run ', 'ls '), word(5), compoundCharArb, word(5))
  .map(([prefix, left, ch, right]) => `${prefix}${left}${ch}${right}`);

test('property: a wildcard allow never approves a compound command', () => {
  fc.assert(
    fc.property(compoundCommandArb, fc.constantFrom('*', 'git *', 'npm *', 'ls *'), (command, pattern) => {
      assert.equal(isCompoundCommand(command), true);
      const decision = explain([{ match: { command: pattern }, action: 'allow_once' }], { command });
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
  );
});

test('property: an exact literal rule may still approve the compound command written out', () => {
  fc.assert(
    fc.property(compoundCommandArb, (command) => {
      const decision = explain([{ match: { command }, action: 'allow_once' }], { command });
      assert.equal(decision.action, 'allow_once');
    }),
  );
});

const escapingPathArb = fc.oneof(
  fc.tuple(word(4)).map(([right]) => `../${right}`),
  fc.tuple(word(4), word(4)).map(([left, right]) => `${left}/../${right}`),
  fc.tuple(word(4)).map(([left]) => `${left}/..`),
  fc.tuple(word(4), word(4)).map(([left, right]) => `${left}\\..\\${right}`),
  fc.tuple(word(4)).map(([right]) => `\0${right}`),
);

test('property: a wildcard allow never approves an escaping path', () => {
  fc.assert(
    fc.property(escapingPathArb, fc.constantFrom('*', 'src/*'), (path, pattern) => {
      assert.equal(isEscapingPath(path), true);
      const decision = explain([{ match: { path: pattern }, action: 'allow_once' }], { path });
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
  );
});

test('property: forgetSession removes exactly the rules scoped to that session', () => {
  const scopedRuleArb: fc.Arbitrary<RawRule> = fc
    .tuple(fc.constantFrom(...POLICY_ACTIONS), optional(fc.constantFrom('s1', 's2', 's3')))
    .map(
      ([action, sessionId]): RawRule => ({
        match: sessionId === undefined ? {} : { sessionId },
        action,
      }),
    );

  fc.assert(
    fc.property(
      fc.array(scopedRuleArb, { maxLength: 8 }),
      fc.constantFrom('s1', 's2', 's3', 's4'),
      (rules, target) => {
        const policy = createPolicy();
        policy.add([...rules]);
        const expected = rules.filter((rule) => rule.match.sessionId === target).length;

        assert.equal(policy.forgetSession(target), expected);
        assert.equal(policy.rules().length, rules.length - expected);
        assert.equal(
          policy.rules().every((rule) => rule.match.sessionId !== target),
          true,
        );
        assert.equal(policy.forgetSession(target), 0, 'forgetting twice removes nothing more');
      },
    ),
  );
});

const ALLOW_KINDS: readonly AttentionOptionKind[] = ['allow_once', 'allow_always'];
const REJECT_KINDS: readonly AttentionOptionKind[] = ['reject_once', 'reject_always'];

test('property: bindOutcome stays inside the action tier and never crosses it', () => {
  const optionsArb = fc
    .array(fc.constantFrom(...ATTENTION_OPTION_KINDS), { maxLength: 6 })
    .map((kinds): AttentionOption[] =>
      kinds.map((kind, index) => ({ id: `opt-${index}`, label: kind, kind })),
    );

  const requestWith = (options: AttentionOption[]): AttentionRequest => ({
    id: 'att_property',
    sessionId: 'ses_property',
    generation: 1,
    kind: 'permission',
    title: 'Run?',
    createdAt: 0,
    canDefer: false,
    options,
  });

  fc.assert(
    fc.property(fc.constantFrom(...POLICY_ACTIONS), optionsArb, (action, options) => {
      const outcome = bindOutcome(action, requestWith(options));
      if (action === 'defer') return assert.deepEqual(outcome, { type: 'deferred' });
      if (action === 'abort') return assert.deepEqual(outcome, { type: 'cancelled' });

      const tier = action.startsWith('allow') ? ALLOW_KINDS : REJECT_KINDS;
      const hasTierOption = options.some((option) => tier.includes(option.kind));
      if (outcome.type === 'selected') {
        const chosen = options.find((option) => option.id === outcome.optionId);
        assert.ok(
          chosen !== undefined && tier.includes(chosen.kind),
          'selected option is in the action tier',
        );
      } else {
        assert.equal(hasTierOption, false, 'a bare outcome implies no option in the tier was offered');
        assert.equal(outcome.type, action.startsWith('allow') ? 'approved' : 'rejected');
      }
    }),
  );
});
