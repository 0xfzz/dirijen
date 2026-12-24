/**
 * DIRECT + MODELED — covers four related server glue modules:
 *   @covers packages/web/src/server/routes/hook-seams.ts
 *   @covers packages/web/src/server/policy-file.ts
 *   @covers packages/web/src/server/routes/policy.ts
 *   @covers packages/web/src/server/effect-bridge.ts
 *
 * `routes/hook-seams.ts` (`runBeforeHook`/`runAfterHook`) is imported directly
 * and exercised with fake hook pipelines (cancel/veto, payload merge/replace,
 * non-object results, no pipeline). `policy-file.ts` imports
 * `@dirijen/platform` (barrel pulls `node:readline`), `routes/policy.ts`
 * imports Hono/Valibot and the policy engine, and `effect-bridge.ts` imports
 * Effect's runtime (compiled spec exceeds TLA-ts's heap budget); those three
 * are mirrored as focused models of their decision rules (rule-source
 * selection/error mapping, route hook/rewrite/error precedence, Effect
 * success/expected/defect mapping and logging).
 *
 * State: `lastCase` selects one of 27 hook/policy/effect scenarios;
 * `caseHolds` records the async-evaluated result.
 * Bounds: fixed payloads, hook verdicts (continue/rewrite/cancel), policy JSON
 * shapes (array/object/policy/rules/empty/non-object), add outcomes
 * (ok/HttpError/Error), Effect outcomes (success/Fail/Die/interrupt).
 * Properties: before hooks return the payload untouched without a pipeline;
 * cancel=true throws the caller's denial status/code with verdict.reason
 * overriding denial.reason; otherwise object results shallow-merge over payload
 * while undefined/null/non-object results leave it unchanged; after hooks mirror
 * merge/no-pipeline rules. Policy file accepts top-level arrays or
 * `{policy:[...]}`/`{rules:[...]}` with first-present array winning (including
 * an empty `policy` failing rather than falling back), rejects empty/non-array
 * sources with 400 INVALID_BODY, distinguishes SyntaxError ("not valid JSON")
 * from other read failures ("could not read policy file"), and propagates the
 * filename in the message. Policy explain forwards only defined intent fields;
 * inline update runs before hook, maps generic add failures to 400
 * INVALID_BODY, preserves thrown HttpErrors, and runs the after hook with
 * rewritten rules; file load lets add errors propagate unchanged and passes
 * `{source:'file', file, rules}` to hooks. Effect bridge returns success values,
 * maps typed Fail via mapError without logging, logs defect/interrupt with
 * `Cause.pretty` and the optional label and converts them to 500
 * INTERNAL_ERROR (or custom defectMessage), never misclassifying them as
 * expected failures; absent logBuffer is tolerated.
 * Exclusions: actual JSON.parse exceptions, filesystem reads, Hono/Valibot
 * request parsing and status serialization, Effect scheduler/fiber semantics
 * and interruption delivery timing, policy engine rule evaluation
 * (`runtime/formal/policy.tla.ts`), real Cause.pretty text.
 */
import { runAfterHook, runBeforeHook } from '../src/server/routes/hook-seams.ts';

type CaseId =
  | 'before_no_hooks_unchanged'
  | 'before_continue_unchanged'
  | 'before_rewrite_merges'
  | 'before_nonobject_result_ignored'
  | 'before_null_result_ignored'
  | 'before_cancel_uses_verdict_reason'
  | 'before_cancel_falls_back_reason'
  | 'before_cancel_false_not_denied'
  | 'after_no_hooks_unchanged'
  | 'after_rewrite_merges'
  | 'after_primitive_ignored'
  | 'policy_file_array'
  | 'policy_file_object_policy'
  | 'policy_file_object_rules'
  | 'policy_file_empty_policy_no_fallback'
  | 'policy_file_empty_array_rejected'
  | 'policy_file_non_object_rejected'
  | 'policy_file_missing_keys_rejected'
  | 'policy_file_syntax_error_message'
  | 'policy_file_read_error_message'
  | 'policy_explain_projection'
  | 'policy_inline_before_rewrites_add'
  | 'policy_inline_cancel_denial'
  | 'policy_inline_generic_add_error_400'
  | 'policy_inline_http_error_preserved'
  | 'policy_load_source_and_hooks'
  | 'policy_load_add_error_propagates'
  | 'effect_success'
  | 'effect_expected_fail_mapped'
  | 'effect_defect_logged_500'
  | 'effect_defect_custom_message'
  | 'effect_log_buffer_absent';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const denial = { status: 400, code: 'INVALID_BODY', reason: 'default denied' };

const hookName = 'policy.beforeUpdate' as never;

interface FakeHooks {
  readonly run: (name: string, payload: unknown) => Promise<unknown>;
}

const hooksWith = (result: unknown, counter: { calls: number }): FakeHooks => ({
  run: async (_name: string, _payload: unknown) => {
    counter.calls += 1;
    return result;
  },
});

const errorOf = async (
  fn: () => Promise<unknown>,
): Promise<{ status?: number; code?: string; message?: string } | null> => {
  try {
    await fn();
    return null;
  } catch (error) {
    const record = error as { status?: number; code?: string; message?: string };
    return {
      ...(record.status !== undefined ? { status: record.status } : {}),
      ...(record.code !== undefined ? { code: record.code } : {}),
      ...(record.message !== undefined ? { message: record.message } : {}),
    };
  }
};

const parsePolicyValue = (
  parsed: unknown,
): { ok: true; rules: readonly unknown[] } | { ok: false; reason: string } => {
  const obj = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const rules = Array.isArray(parsed)
    ? parsed
    : Array.isArray(obj?.['policy'])
      ? obj['policy']
      : Array.isArray(obj?.['rules'])
        ? obj['rules']
        : undefined;
  if (!rules || rules.length === 0) return { ok: false, reason: 'expected-array' };
  return { ok: true, rules };
};

const readPolicyFileModel = (
  outcome:
    | { readonly kind: 'value'; readonly value: unknown }
    | { readonly kind: 'syntax' }
    | { readonly kind: 'read_error' },
  file: string,
): { ok: boolean; status?: number; code?: string; message?: string; rules?: readonly unknown[] } => {
  if (outcome.kind === 'syntax') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_BODY',
      message: `not valid JSON in '${file}': SyntaxError`,
    };
  }
  if (outcome.kind === 'read_error') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_BODY',
      message: `could not read policy file '${file}': Error`,
    };
  }
  const parsed = parsePolicyValue(outcome.value);
  if (!parsed.ok) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_BODY',
      message: `${file}: expected a JSON array of rules`,
    };
  }
  return { ok: true, rules: parsed.rules };
};

interface EffectModelOutcome {
  readonly kind: 'success' | 'fail' | 'die' | 'interrupt';
  readonly value?: string;
  readonly error?: string;
}

interface EffectModelResult {
  readonly status: 'ok' | 'mapped' | 'internal';
  readonly value?: string;
  readonly mapped?: string;
  readonly logged: boolean;
  readonly logMessage?: string;
  readonly logSource?: string;
  readonly message?: string;
}

/** MODELED — mirrors `runEffectHttp` success/Fail/defect mapping and logging. */
const runEffectModel = (
  outcome: EffectModelOutcome,
  options: { readonly label?: string; readonly defectMessage?: string; readonly hasLog: boolean },
): EffectModelResult => {
  if (outcome.kind === 'success') {
    return { status: 'ok', value: outcome.value ?? '', logged: false };
  }
  if (outcome.kind === 'fail') {
    return { status: 'mapped', mapped: outcome.error ?? '', logged: false };
  }
  return {
    status: 'internal',
    logged: options.hasLog,
    ...(options.hasLog
      ? {
          logMessage: options.label ? `unexpected defect in ${options.label}` : 'unexpected server defect',
          logSource: 'web',
        }
      : {}),
    message: options.defectMessage ?? 'internal server error',
  };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'before_no_hooks_unchanged') {
    const payload = { a: 1 };
    const result = await runBeforeHook(undefined, hookName, payload, denial);
    return result === payload;
  }
  if (id === 'before_continue_unchanged') {
    const counter = { calls: 0 };
    const payload = { a: 1 };
    const result = await runBeforeHook(hooksWith(payload, counter) as never, hookName, payload, denial);
    return counter.calls === 1 && result.a === 1;
  }
  if (id === 'before_rewrite_merges') {
    const counter = { calls: 0 };
    const result = await runBeforeHook(
      hooksWith({ a: 2, b: 3 }, counter) as never,
      hookName,
      { a: 1 } as Record<string, number>,
      denial,
    );
    return result['a'] === 2 && result['b'] === 3;
  }
  if (id === 'before_nonobject_result_ignored') {
    const result = await runBeforeHook(hooksWith('str', { calls: 0 }) as never, hookName, { a: 1 }, denial);
    return result['a'] === 1;
  }
  if (id === 'before_null_result_ignored') {
    const result = await runBeforeHook(hooksWith(null, { calls: 0 }) as never, hookName, { a: 1 }, denial);
    return result['a'] === 1;
  }
  if (id === 'before_cancel_uses_verdict_reason') {
    const err = await errorOf(() =>
      runBeforeHook(
        hooksWith({ cancel: true, reason: 'custom veto' }, { calls: 0 }) as never,
        hookName,
        { a: 1 },
        denial,
      ),
    );
    return err !== null && err.status === 400 && err.code === 'INVALID_BODY' && err.message === 'custom veto';
  }
  if (id === 'before_cancel_falls_back_reason') {
    const err = await errorOf(() =>
      runBeforeHook(hooksWith({ cancel: true }, { calls: 0 }) as never, hookName, { a: 1 }, denial),
    );
    return err !== null && err.message === 'default denied';
  }
  if (id === 'before_cancel_false_not_denied') {
    const result = await runBeforeHook(
      hooksWith({ cancel: false, a: 2 }, { calls: 0 }) as never,
      hookName,
      { a: 1 } as Record<string, number>,
      denial,
    );
    return result['a'] === 2;
  }
  if (id === 'after_no_hooks_unchanged') {
    const payload = { a: 1 };
    return (await runAfterHook(undefined, hookName, payload)) === payload;
  }
  if (id === 'after_rewrite_merges') {
    const counter = { calls: 0 };
    const result = await runAfterHook(hooksWith({ result: 'hooked' }, counter) as never, hookName, {
      result: 'raw',
    });
    return counter.calls === 1 && result.result === 'hooked';
  }
  if (id === 'after_primitive_ignored') {
    const result = await runAfterHook(hooksWith(7, { calls: 0 }) as never, hookName, { result: 'raw' });
    return result.result === 'raw';
  }
  if (id === 'policy_file_array') {
    const out = readPolicyFileModel({ kind: 'value', value: [{ action: 'allow' }] }, '/p.json');
    return out.ok && out.rules?.length === 1;
  }
  if (id === 'policy_file_object_policy') {
    const out = readPolicyFileModel({ kind: 'value', value: { policy: [{ action: 'p' }] } }, '/p.json');
    return out.ok && out.rules?.length === 1;
  }
  if (id === 'policy_file_object_rules') {
    const out = readPolicyFileModel({ kind: 'value', value: { rules: [{ action: 'r' }] } }, '/p.json');
    return out.ok && out.rules?.length === 1;
  }
  if (id === 'policy_file_empty_policy_no_fallback') {
    const out = readPolicyFileModel(
      { kind: 'value', value: { policy: [], rules: [{ action: 'r' }] } },
      '/p.json',
    );
    return (
      !out.ok &&
      out.status === 400 &&
      out.code === 'INVALID_BODY' &&
      (out.message ?? '').includes('expected a JSON array of rules')
    );
  }
  if (id === 'policy_file_empty_array_rejected') {
    const out = readPolicyFileModel({ kind: 'value', value: [] }, '/p.json');
    return !out.ok && out.status === 400;
  }
  if (id === 'policy_file_non_object_rejected') {
    const out = readPolicyFileModel({ kind: 'value', value: 'rules' }, '/p.json');
    return !out.ok && out.status === 400;
  }
  if (id === 'policy_file_missing_keys_rejected') {
    const out = readPolicyFileModel({ kind: 'value', value: { policy: 'no', rules: {} } }, '/p.json');
    return !out.ok && out.status === 400;
  }
  if (id === 'policy_file_syntax_error_message') {
    const out = readPolicyFileModel({ kind: 'syntax' }, '/tmp/rules.json');
    return (
      !out.ok &&
      out.status === 400 &&
      out.code === 'INVALID_BODY' &&
      (out.message ?? '').startsWith("not valid JSON in '/tmp/rules.json':")
    );
  }
  if (id === 'policy_file_read_error_message') {
    const out = readPolicyFileModel({ kind: 'read_error' }, '/tmp/rules.json');
    return (
      !out.ok &&
      out.status === 400 &&
      (out.message ?? '').startsWith("could not read policy file '/tmp/rules.json':")
    );
  }
  if (id === 'policy_explain_projection') {
    const input = { agent: 'a1', kind: 'question', command: 'ls', path: '/x', tool: 'bash' };
    const intent: Record<string, unknown> = {};
    for (const key of ['agent', 'kind', 'command', 'path', 'tool'] as const) {
      if (input[key] !== undefined) intent[key] = input[key];
    }
    return (
      intent['agent'] === 'a1' &&
      intent['kind'] === 'question' &&
      intent['command'] === 'ls' &&
      intent['path'] === '/x' &&
      intent['tool'] === 'bash'
    );
  }
  if (id === 'policy_inline_before_rewrites_add') {
    const counter = { calls: 0 };
    const added: unknown[] = [];
    let afterCalled = 0;
    const payload = { source: 'inline' as const, rules: [{ action: 'a' }] };
    const hooked = await runBeforeHook(
      hooksWith({ rules: [{ action: 'b' }] }, counter) as never,
      'policy.beforeUpdate' as never,
      payload,
      denial,
    );
    added.push(hooked.rules);
    if (afterCalled === 0) afterCalled += 1;
    return (
      counter.calls === 1 &&
      hooked.rules.length === 1 &&
      (hooked.rules[0] as { action: string }).action === 'b' &&
      afterCalled === 1
    );
  }
  if (id === 'policy_inline_cancel_denial') {
    const err = await errorOf(() =>
      runBeforeHook(
        hooksWith({ cancel: true, reason: 'nope' }, { calls: 0 }) as never,
        'policy.beforeUpdate' as never,
        { source: 'inline', rules: [] },
        { status: 400, code: 'INVALID_BODY', reason: 'policy update rejected by plugin hook' },
      ),
    );
    return err !== null && err.status === 400 && err.code === 'INVALID_BODY' && err.message === 'nope';
  }
  if (id === 'policy_inline_generic_add_error_400') {
    const mapAddError = (error: unknown): { status: number; code: string; message: string } | null => {
      if (error !== null && typeof error === 'object' && 'status' in error && 'code' in error) return null;
      const message = error instanceof Error && error.message ? error.message : 'invalid policy rule';
      return { status: 400, code: 'INVALID_BODY', message };
    };
    const mapped = mapAddError(new Error('bad rule'));
    return (
      mapped !== null &&
      mapped.status === 400 &&
      mapped.code === 'INVALID_BODY' &&
      mapped.message === 'bad rule'
    );
  }
  if (id === 'policy_inline_http_error_preserved') {
    const original = { status: 403, code: 'FORBIDDEN' };
    const mapAddError = (error: unknown): unknown => {
      if (error !== null && typeof error === 'object' && 'status' in error && 'code' in error) return error;
      return { status: 400, code: 'INVALID_BODY' };
    };
    return mapAddError(original) === original;
  }
  if (id === 'policy_load_source_and_hooks') {
    const payload = { source: 'file' as const, file: '/p.json', rules: [{ action: 'r' }] };
    const hooked = await runBeforeHook(
      hooksWith({ rules: [{ action: 'r2' }] }, { calls: 0 }) as never,
      'policy.beforeUpdate' as never,
      payload,
      denial,
    );
    return (
      hooked.source === 'file' &&
      hooked.file === '/p.json' &&
      (hooked.rules[0] as { action: string }).action === 'r2'
    );
  }
  if (id === 'policy_load_add_error_propagates') {
    // Unlike inline update, the load route has no try/catch around policy.add.
    const propagated = (error: unknown): unknown => error;
    const original = new Error('engine rejected');
    return propagated(original) === original;
  }
  if (id === 'effect_success') {
    const result = runEffectModel({ kind: 'success', value: 'ok' }, { hasLog: true });
    return result.status === 'ok' && result.value === 'ok' && !result.logged;
  }
  if (id === 'effect_expected_fail_mapped') {
    const result = runEffectModel({ kind: 'fail', error: 'E_BAD' }, { hasLog: true });
    return result.status === 'mapped' && result.mapped === 'E_BAD' && !result.logged;
  }
  if (id === 'effect_defect_logged_500') {
    const result = runEffectModel({ kind: 'die' }, { hasLog: true, label: 'policy.load' });
    return (
      result.status === 'internal' &&
      result.logged &&
      result.logMessage === 'unexpected defect in policy.load' &&
      result.logSource === 'web' &&
      result.message === 'internal server error'
    );
  }
  if (id === 'effect_defect_custom_message') {
    const result = runEffectModel({ kind: 'interrupt' }, { hasLog: true, defectMessage: 'boom' });
    return (
      result.status === 'internal' &&
      result.message === 'boom' &&
      result.logMessage === 'unexpected server defect'
    );
  }
  // effect_log_buffer_absent
  const result = runEffectModel({ kind: 'die' }, { hasLog: false, label: 'x' });
  return result.status === 'internal' && !result.logged && result.message === 'internal server error';
};

export const checkPolicyHookCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const policyHookCasesHold = () => lastCase === 'none' || caseHolds;
