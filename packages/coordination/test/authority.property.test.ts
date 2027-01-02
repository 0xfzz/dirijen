import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  ALL_COORD_SCOPES,
  attenuateChildCaps,
  attenuateChildScopes,
  CAP_CEILINGS,
  COST_TIER_RANK,
  type CoordScope,
  type CostTier,
  DEFAULT_COORD_CAPS,
  sanitizeChildEnv,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('authority.property: monotonic scope, cap, and costTier attenuation never escalate beyond parent', async () => {
  const costTierArb = fc.constantFrom<CostTier>('free', 'economy', 'standard', 'frontier');
  const scopeArb = fc.subarray([...ALL_COORD_SCOPES]);

  await fc.assert(
    fc.property(
      scopeArb,
      scopeArb,
      costTierArb,
      costTierArb,
      fc.integer({ min: 0, max: 10 }),
      fc.integer({ min: 0, max: 10 }),
      fc.boolean(),
      (parentScopes, reqScopes, parentCost, reqCost, parentDepth, reqDepth, reqUncataloged) => {
        const childScopes = attenuateChildScopes(parentScopes, reqScopes);
        assert.ok(!childScopes.includes('catalog-write' as CoordScope));
        for (const s of childScopes) {
          assert.ok(parentScopes.includes(s));
        }

        const parentCaps = {
          ...DEFAULT_COORD_CAPS,
          maxDepth: Math.min(parentDepth, CAP_CEILINGS.maxDepth),
          maxCostTier: parentCost,
          allowUncatalogedModels: false,
        };
        const childCaps = attenuateChildCaps(parentCaps, {
          maxDepth: reqDepth,
          maxCostTier: reqCost,
          allowUncatalogedModels: reqUncataloged,
        });

        assert.ok(childCaps.maxDepth <= parentCaps.maxDepth);
        assert.ok(childCaps.maxDepth <= CAP_CEILINGS.maxDepth);
        assert.ok(COST_TIER_RANK[childCaps.maxCostTier] <= COST_TIER_RANK[parentCaps.maxCostTier]);
        assert.equal(childCaps.allowUncatalogedModels, false);
      },
    ),
    fcParams,
  );
});

test('authority.property: sanitizeChildEnv always strips DIRIJEN_WEB_* and overwrites DIRIJEN_AGENT_*', async () => {
  await fc.assert(
    fc.property(
      fc.dictionary(
        fc.string({ minLength: 1, maxLength: 20 }).filter((k) => !k.includes('=')),
        fc.string({ maxLength: 40 }),
      ),
      fc.string({ minLength: 1, maxLength: 30 }),
      fc.string({ minLength: 1, maxLength: 30 }),
      (extra, webSecret, childToken) => {
        const env = sanitizeChildEnv(
          {
            PATH: '/usr/bin',
            DIRIJEN_WEB_PASSWORD: webSecret,
            DIRIJEN_WEB_TOKEN: webSecret,
            DIRIJEN_AGENT_TOKEN: 'leaked_parent_token',
          },
          { DIRIJEN_AGENT_TOKEN: childToken },
          extra,
        );
        for (const key of Object.keys(env)) {
          assert.ok(!key.startsWith('DIRIJEN_WEB_'));
        }
        assert.equal(env['DIRIJEN_AGENT_TOKEN'], childToken);
      },
    ),
    fcParams,
  );
});
