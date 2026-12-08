/**
 * Attention policy evaluation and rule loading routes.
 */

import type { PolicyIntent } from '@dirijen/core';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { readPolicyRulesFile } from '../policy-file.ts';
import { parseJsonBody, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const explainSchema = v.object({
  agent: v.optional(v.string()),
  kind: v.optional(v.string()),
  command: v.optional(v.string()),
  path: v.optional(v.string()),
  tool: v.optional(v.string()),
});

const rulesArraySchema = v.array(v.record(v.string(), v.unknown()));

const policyBodySchema = v.union([
  rulesArraySchema,
  v.object({
    rules: rulesArraySchema,
  }),
]);

const loadPolicySchema = v.object({
  file: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
});

export const policyRoutes: WireModule = {
  name: 'policy',
  register(app, { dirijen, hooks }) {
    app.post('/api/policy/explain', async (c) => {
      const body = await parseJsonBody(c, explainSchema);
      return c.json(await dirijen.policy.explain(body as unknown as PolicyIntent), 200);
    });

    app.post('/api/policy', async (c) => {
      const body = await parseJsonBody(c, policyBodySchema);
      const rawRules = Array.isArray(body) ? body : body.rules;
      const { rules } = await runBeforeHook(
        hooks,
        'policy.beforeUpdate',
        { source: 'inline' as const, rules: rawRules },
        { status: 400, code: 'INVALID_BODY', reason: 'policy update rejected by plugin hook' },
      );
      try {
        dirijen.policy.add(rules as unknown as Parameters<typeof dirijen.policy.add>[0]);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(
          400,
          'INVALID_BODY',
          error instanceof Error ? error.message : 'invalid policy rule',
        );
      }
      await runAfterHook(hooks, 'policy.afterUpdate', { source: 'inline' as const, rules });
      return c.body(null, 204);
    });

    app.post('/api/policy/load', async (c) => {
      const body = await parseJsonBody(c, loadPolicySchema);
      const loadedRules = await readPolicyRulesFile(body.file);
      const { rules } = await runBeforeHook(
        hooks,
        'policy.beforeUpdate',
        { source: 'file' as const, file: body.file, rules: loadedRules },
        { status: 400, code: 'INVALID_BODY', reason: 'policy load rejected by plugin hook' },
      );
      dirijen.policy.add(rules as unknown as Parameters<typeof dirijen.policy.add>[0]);
      await runAfterHook(hooks, 'policy.afterUpdate', { source: 'file' as const, file: body.file, rules });
      return c.body(null, 204);
    });
  },
};
