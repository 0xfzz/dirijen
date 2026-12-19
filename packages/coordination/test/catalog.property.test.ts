import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { COST_TIER_RANK, CoordError, type CostTier, createCoordService } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('catalog.property: recommend always picks cheapest ready matching profile <= maxCostTier', async () => {
  const costTierArb = fc.constantFrom<CostTier>('free', 'economy', 'standard', 'frontier');
  const capArb = fc.subarray(['explore', 'implement', 'tests', 'review'], { minLength: 1 });

  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          id: fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/),
          costTier: costTierArb,
          capabilities: capArb,
          priority: fc.integer({ min: 0, max: 50 }),
          enabled: fc.boolean(),
        }),
        { minLength: 1, maxLength: 10 },
      ),
      costTierArb,
      fc.constantFrom('explore', 'implement', 'tests', 'review'),
      async (specs, maxCostTier, wantedCap) => {
        const service = createCoordService({ path: ':memory:' });
        try {
          const unique = new Map<string, (typeof specs)[number]>();
          for (const s of specs) unique.set(s.id, s);

          for (const s of unique.values()) {
            await service.catalog.upsert({
              id: s.id,
              title: s.id,
              adapterId: 'synth',
              model: `m-${s.id}`,
              costTier: s.costTier,
              capabilities: s.capabilities,
              goodFor: 'Property test',
              priority: s.priority,
              enabled: s.enabled,
            });
          }

          const eligible = [...unique.values()].filter(
            (s) =>
              s.enabled &&
              s.capabilities.includes(wantedCap) &&
              COST_TIER_RANK[s.costTier] <= COST_TIER_RANK[maxCostTier],
          );

          if (eligible.length === 0) {
            await assert.rejects(
              () => service.catalog.recommend({ capabilities: [wantedCap], maxCostTier }),
              (err: unknown) => err instanceof CoordError && err.code === 'CATALOG_NO_MATCH',
            );
          } else {
            const winner = await service.catalog.recommend({ capabilities: [wantedCap], maxCostTier });
            const minEligibleRank = Math.min(...eligible.map((e) => COST_TIER_RANK[e.costTier]));
            assert.equal(COST_TIER_RANK[winner.costTier], minEligibleRank);
            assert.ok(COST_TIER_RANK[winner.costTier] <= COST_TIER_RANK[maxCostTier]);
          }
        } finally {
          await service.close();
        }
      },
    ),
    fcParams,
  );
});
