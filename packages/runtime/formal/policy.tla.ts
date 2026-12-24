/**
 * DIRECT — exercises `packages/runtime/src/policy.ts` (`createPolicy`, `add`,
 * `explain`, `rules`, `forgetSession`, `compileGlobMatcher`, wildcard refusal).
 *
 * State: `rules` (current rules), `intent` (selected test intent), `sessionTarget`.
 * Bounds: at most 2 rules; 5 rule kinds; 4 intent kinds; 2 session ids.
 * No constraints or symmetry reductions.
 * Exclusions: web route persistence, attention binding (`bindOutcome`).
 */
import type { PolicyIntent } from '@dirijen/protocol';
import { createPolicy, type PolicyAction, type PolicyMatch, type PolicyRule } from '../src/policy.ts';

type RuleKind = 'allow_all' | 'allow_git' | 'deny_rm' | 'allow_session' | 'allow_path';
type IntentKind =
  | 'plain_git'
  | 'compound'
  | 'compound_subshell'
  | 'compound_brace'
  | 'escape'
  | 'session1'
  | 'rm';
type SessionTarget = 's1' | 's2';

let rules: PolicyRule[] = [];
let intent: IntentKind = 'plain_git';
let sessionTarget: SessionTarget = 's1';

const ruleFor = (kind: RuleKind): { match: PolicyMatch; action: PolicyAction } => {
  if (kind === 'allow_all') return { action: 'allow_once', match: { command: '*' } };
  if (kind === 'allow_git') return { action: 'allow_always', match: { command: 'git *' } };
  if (kind === 'deny_rm') return { action: 'reject_always', match: { command: 'rm *' } };
  if (kind === 'allow_session') return { action: 'allow_once', match: { sessionId: 's1' } };
  return { action: 'allow_once', match: { path: '/workspace/*' } };
};

const intentFor = (kind: IntentKind): PolicyIntent => {
  if (kind === 'plain_git') return { command: 'git status' };
  if (kind === 'compound') return { command: 'git status; rm -rf /' };
  if (kind === 'compound_subshell') return { command: '(rm -rf /)' };
  if (kind === 'compound_brace') return { command: '{rm,-rf,/}' };
  if (kind === 'escape') return { path: '/workspace/../etc/passwd' };
  if (kind === 'session1') return { sessionId: 's1' };
  return { command: 'rm -rf /tmp/a' };
};

const build = (input: readonly PolicyRule[]) => {
  const engine = createPolicy();
  engine.add(
    input.map((rule) => ({ action: rule.action, match: rule.match })),
    'formal',
  );
  return engine;
};

const decisionFor = (input: readonly PolicyRule[], selected: IntentKind) =>
  build(input).explain(intentFor(selected));

export const chooseIntent = (next: IntentKind) => {
  intent = next;
};

export const chooseSessionTarget = (next: SessionTarget) => {
  sessionTarget = next;
};

export const addRule = (kind: RuleKind) => {
  if (rules.length >= 2) return;
  const engine = build(rules);
  engine.add([ruleFor(kind)], 'formal');
  rules = [...engine.rules()];
};

export const forgetSession = (target: SessionTarget) => {
  const engine = build(rules);
  engine.forgetSession(target);
  rules = [...engine.rules()];
};

export const orderDoesNotChangeDecision = () => {
  const forward = decisionFor(rules, intent);
  const reversed = decisionFor([...rules].reverse(), intent);
  return forward.action === reversed.action;
};

export const noMatchDenies = () => {
  const decision = decisionFor(rules, intent);
  return decision.rule !== null || decision.action === 'reject_once';
};

/** Modeled allow rules are all wildcard/session/path rules; no exact allow exists. */
export const dangerousIntentNeverAllowed = () => {
  if (
    intent !== 'compound' &&
    intent !== 'compound_subshell' &&
    intent !== 'compound_brace' &&
    intent !== 'escape'
  ) {
    return true;
  }
  const action = decisionFor(rules, intent).action;
  return action !== 'allow_once' && action !== 'allow_always';
};

export const forgetSessionOnlyRemovesTarget = () => {
  const engine = build(rules);
  const remaining = rules.filter((rule) => rule.match.sessionId !== sessionTarget).length;
  const removed = engine.forgetSession(sessionTarget);
  const after = engine.rules();
  return (
    removed === rules.length - remaining &&
    after.length === remaining &&
    after.every((rule) => rule.match.sessionId !== sessionTarget)
  );
};
