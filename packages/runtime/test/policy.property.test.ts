/**
 * Property-based invariants for the policy engine (ch. 9 §9.6).
 *
 * `policy.test.ts` pins hand-picked examples; these properties quantify over
 * generated rule sets and intents. The load-bearing claims are the security
 * ones from the module header: conflict resolution is most-restrictive-wins
 * regardless of rule order, a wildcard allow can never stretch over a compound
 * command or an escaping path, and nothing matches by default.
 *
 * Generation is constructive over full-unicode strings: fields are built with
 * `fc.record`/`fc.option` and shell/path shapes are assembled from a separator
 * plus arbitrary text, so no run is discarded to satisfy a precondition. The
 * only `constantFrom` pools left are genuinely closed domains (attention
 * kinds, policy actions) and the shell-compound separator characters.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionOption, AttentionOptionKind, AttentionRequest, PolicyIntent } from '@dirijen/protocol';
import { ATTENTION_KINDS, ATTENTION_OPTION_KINDS } from '@dirijen/protocol';
import * as fc from 'fast-check';
import {
  bindOutcome,
  createPolicy,
  globToRegExp,
  isCompoundCommand,
  isEscapingPath,
  POLICY_ACTIONS,
  type PolicyAction,
  type PolicyMatch,
} from '../src/policy.ts';
import { fcParams } from './setup-fc.ts';

interface RawRule {
  match: PolicyMatch;
  action: PolicyAction;
}

/** Drop glob metachars and line terminators so the result is a literal pattern `.` can span. */
const toLiteralText = (value: string): string => value.replace(/[*?\n\r\u2028\u2029]/g, '');

const literalTextArb: fc.Arbitrary<string> = fc.string({ unit: 'grapheme' }).map(toLiteralText);

const singleGraphemeArb: fc.Arbitrary<string> = fc
  .string({ unit: 'grapheme', minLength: 1, maxLength: 1 })
  .map((ch) => (/[\n\r\u2028\u2029]/.test(ch) ? 'x' : ch));

const literalCharArb: fc.Arbitrary<string> = singleGraphemeArb.map((ch) => toLiteralText(ch) || 'x');

/**
 * One UTF-16 code unit: a glob `?` compiles to regex `.`, which spans exactly
 * one code unit (an astral grapheme is two), so the candidate char between the
 * literal anchors must be unit-sized by construction.
 */
const singleUnitArb: fc.Arbitrary<string> = fc
  .integer({ min: 0, max: 0xffff })
  .map((code) => String.fromCharCode(code))
  .map((ch) => (/[\n\r\u2028\u2029]/.test(ch) ? 'x' : ch));

/** Drop `undefined` fields: the engine coerces present keys, so absence must be real absence. */
function toMatch(values: Record<keyof PolicyMatch, string | undefined>): PolicyMatch {
  const match: PolicyMatch = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) match[key as keyof PolicyMatch] = value;
  }
  return match;
}

const kindArb = fc.constantFrom(...ATTENTION_KINDS);

const matchArb: fc.Arbitrary<PolicyMatch> = fc
  .record({
    agent: fc.option(fc.string(), { nil: undefined }),
    kind: fc.option(fc.string(), { nil: undefined }),
    tool: fc.option(fc.string(), { nil: undefined }),
    command: fc.option(fc.string(), { nil: undefined }),
    path: fc.option(fc.string(), { nil: undefined }),
    sessionId: fc.option(fc.string(), { nil: undefined }),
  })
  .map((values) => toMatch(values));

const intentArb: fc.Arbitrary<PolicyIntent> = fc
  .record({
    agent: fc.option(fc.string(), { nil: undefined }),
    kind: fc.option(kindArb, { nil: undefined }),
    tool: fc.option(fc.string(), { nil: undefined }),
    command: fc.option(fc.string(), { nil: undefined }),
    path: fc.option(fc.string(), { nil: undefined }),
    sessionId: fc.option(fc.string(), { nil: undefined }),
  })
  .map((values) => toMatch(values) as PolicyIntent);

const ruleArb: fc.Arbitrary<RawRule> = fc.record({
  action: fc.constantFrom(...POLICY_ACTIONS),
  match: matchArb,
});

const explain = (rules: readonly RawRule[], intent: PolicyIntent) => {
  const policy = createPolicy();
  policy.add([...rules]);
  return policy.explain(intent);
};

test('property: a literal glob matches exactly itself and nothing longer', async () => {
  await fc.assert(
    fc.property(literalTextArb, fc.string({ minLength: 1 }), (pattern, suffix) => {
      const regex = globToRegExp(pattern);
      assert.equal(regex.test(pattern), true);
      assert.equal(regex.test(pattern + suffix), false);
    }),
    fcParams,
  );
});

test('property: `*` spans any run, `?` spans exactly one char', async () => {
  await fc.assert(
    fc.property(literalTextArb, literalTextArb, literalTextArb, (prefix, middle, suffix) => {
      assert.equal(globToRegExp(`${prefix}*${suffix}`).test(`${prefix}${middle}${suffix}`), true);
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(literalCharArb, singleUnitArb, literalCharArb, (left, mid, right) => {
      const regex = globToRegExp(`${left}?${right}`);
      assert.equal(regex.test(`${left}${mid}${right}`), true);
      assert.equal(regex.test(`${left}${right}`), false);
      assert.equal(regex.test(`${left}${mid}${mid}${right}`), false);
    }),
    fcParams,
  );
});

test('property: the winning action does not depend on rule order', async () => {
  await fc.assert(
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
    fcParams,
  );
});

test('property: an exact deny beats a blanket allow wherever each sits', async () => {
  const fullIntentArb = fc.record({
    sessionId: fc.string(),
    agent: fc.string(),
    kind: kindArb,
    tool: fc.string(),
    command: fc.string(),
    path: fc.string(),
  });
  // Noise rules carry a NUL-suffixed agent that (practically) never equals the
  // intent's; even if one did, the exact deny still outranks any allow.
  await fc.assert(
    fc.property(
      fullIntentArb,
      fc.constantFrom<PolicyAction>('reject_once', 'reject_always', 'abort'),
      fc.constantFrom<PolicyAction>('allow_once', 'allow_always'),
      fc.array(fc.string(), { maxLength: 3 }),
      fc.array(fc.string(), { maxLength: 3 }),
      (intent, denyAction, allowAction, beforeAgents, afterAgents) => {
        const rules: RawRule[] = [
          ...beforeAgents.map(
            (agent): RawRule => ({ match: { agent: `${agent}\u0000ghost` }, action: denyAction }),
          ),
          { match: { ...intent }, action: denyAction },
          ...afterAgents.map(
            (agent): RawRule => ({ match: { agent: `${agent}\u0000ghost` }, action: allowAction }),
          ),
          { match: {}, action: allowAction },
        ];
        assert.equal(explain(rules, intent).action, denyAction);
      },
    ),
    fcParams,
  );
});

test('property: an empty policy denies every intent', async () => {
  await fc.assert(
    fc.property(intentArb, (intent) => {
      const decision = createPolicy().explain(intent);
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
    fcParams,
  );
});

const compoundCharArb = fc.constantFrom(';', '&', '|', '`', '$', '<', '>', '\n', '\r', '\\');
// Pieces carry no glob metachars: a command used as its own rule pattern must
// stay a literal (a `?`/`*` in it would make it a wildcard pattern instead).
const compoundPieceArb = fc.string({ unit: 'grapheme' }).map((value) => value.replace(/[*?]/g, ''));
const compoundCommandArb = fc
  .tuple(compoundPieceArb, compoundCharArb, compoundPieceArb)
  .map(([left, ch, right]) => `${left}${ch}${right}`);

const wildcardCommandPatternArb = fc.oneof(
  fc.constant('*'),
  fc.string().map((lead) => `${lead} *`),
);

test('property: a wildcard allow never approves a compound command', async () => {
  await fc.assert(
    fc.property(compoundCommandArb, wildcardCommandPatternArb, (command, pattern) => {
      assert.equal(isCompoundCommand(command), true);
      const decision = explain([{ match: { command: pattern }, action: 'allow_once' }], { command });
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
    fcParams,
  );
});

test('property: an exact literal rule may still approve the compound command written out', async () => {
  await fc.assert(
    fc.property(compoundCommandArb, (command) => {
      const decision = explain([{ match: { command }, action: 'allow_once' }], { command });
      assert.equal(decision.action, 'allow_once');
    }),
    fcParams,
  );
});

const escapingPathArb = fc.oneof(
  fc.string().map((right) => `../${right}`),
  fc.tuple(fc.string(), fc.string()).map(([left, right]) => `${left}/../${right}`),
  fc.string().map((left) => `${left}/..`),
  fc.tuple(fc.string(), fc.string()).map(([left, right]) => `${left}\\..\\${right}`),
  fc.string().map((right) => `\u0000${right}`),
);

const wildcardPathPatternArb = fc.oneof(
  fc.constant('*'),
  fc.string().map((lead) => `${lead}/*`),
);

test('property: a wildcard allow never approves an escaping path', async () => {
  await fc.assert(
    fc.property(escapingPathArb, wildcardPathPatternArb, (path, pattern) => {
      assert.equal(isEscapingPath(path), true);
      const decision = explain([{ match: { path: pattern }, action: 'allow_once' }], { path });
      assert.equal(decision.action, 'reject_once');
      assert.equal(decision.rule, null);
    }),
    fcParams,
  );
});

test('property: forgetSession removes exactly the rules scoped to that session', async () => {
  const scopedRuleArb: fc.Arbitrary<RawRule> = fc
    .tuple(fc.constantFrom(...POLICY_ACTIONS), fc.option(fc.string(), { nil: undefined }))
    .map(
      ([action, sessionId]): RawRule => ({
        match: sessionId === undefined ? {} : { sessionId },
        action,
      }),
    );

  await fc.assert(
    fc.property(fc.array(scopedRuleArb, { maxLength: 8 }), fc.string(), (rules, target) => {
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
    }),
    fcParams,
  );
});

const ALLOW_KINDS: readonly AttentionOptionKind[] = ['allow_once', 'allow_always'];
const REJECT_KINDS: readonly AttentionOptionKind[] = ['reject_once', 'reject_always'];

test('property: bindOutcome stays inside the action tier and never crosses it', async () => {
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

  await fc.assert(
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
    fcParams,
  );
});
