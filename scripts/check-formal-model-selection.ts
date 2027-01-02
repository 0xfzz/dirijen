import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { affectedModels, citedSources } from './lib/formal-affected.ts';
import { resolveFormalBase, runFormalPassed } from './lib/formal-base.ts';
import {
  parseFormalShard,
  planFormalShards,
  selectFormalModels,
  shardFormalModels,
} from './lib/formal-model-selection.ts';
import {
  judgeRun,
  type ModelResult,
  type ModelRun,
  reportLines,
  reportMarkdown,
} from './lib/formal-verdict.ts';

const models = [
  '/workspace/packages/a/formal/a.tla.ts',
  '/workspace/packages/a/formal/b.tla.ts',
  '/workspace/packages/b/formal/c.tla.ts',
  '/workspace/plugins/c/formal/d.tla.ts',
];

test('formal selection preserves the default all-model contract', () => {
  assert.deepEqual(selectFormalModels(models, [], '/workspace'), models);
  assert.deepEqual(selectFormalModels(models, ['packages/a/formal/a.tla.ts'], '/workspace'), [models[0]]);
  assert.deepEqual(selectFormalModels(models, ['packages/a'], '/workspace'), models.slice(0, 2));
  assert.throws(() => selectFormalModels(models, ['packages/a/missing'], '/workspace'), /matched no models/);
  assert.throws(() => selectFormalModels(models, ['../outside'], '/workspace'), /outside the repository/);
  assert.throws(() => selectFormalModels(models, ['..'], '/workspace'), /outside the repository/);
  assert.deepEqual(
    selectFormalModels(models, ['packages/a', 'packages/a/formal/a.tla.ts'], '/workspace'),
    models.slice(0, 2),
  );
});

test('formal selection is deterministic, rooted, and deduplicated', async () => {
  await fc.assert(
    fc.property(
      fc.subarray(models),
      fc.subarray(['packages/a', 'plugins/c', 'packages/a/formal/b.tla.ts']),
      (cases, selectors) => {
        if (selectors.length > 0) {
          const hasOverlap = cases.some((model) =>
            selectors.some((selector) => model.startsWith(resolve('/workspace', selector))),
          );
          if (!hasOverlap) {
            assert.throws(() => selectFormalModels(cases, selectors, '/workspace'), /matched no models/);
            return;
          }
        }
        const selected = selectFormalModels(cases, selectors, '/workspace');
        assert.ok(selected.every((model) => cases.includes(model)));
        assert.equal(new Set(selected).size, selected.length);
        assert.deepEqual(selected, selectFormalModels(cases, selectors, '/workspace'));
        for (const file of selected) assert.equal(resolve(file).startsWith('/workspace/'), true);
      },
    ),
    { numRuns: 128 },
  );
});

test('formal sharding partitions all models evenly without overlap', async () => {
  await fc.assert(
    fc.property(
      fc
        .array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 60 })
        .map((items) => [...new Set(items)]),
      fc.integer({ min: 1, max: 8 }),
      (items, total) => {
        const seen: string[] = [];
        for (let index = 1; index <= total; index += 1) {
          seen.push(...shardFormalModels(items, parseFormalShard(`${index}/${total}`)));
        }
        assert.equal(seen.length, items.length);
        assert.deepEqual(new Set(seen), new Set(items));
      },
    ),
    { numRuns: 100 },
  );
  assert.throws(() => parseFormalShard('0/4'), /1 <= index <= total/);
  assert.throws(() => parseFormalShard('5/4'), /1 <= index <= total/);
  assert.throws(() => parseFormalShard('abc'), /<index>\/<total>/);
});

test('formal shard planning skips empty runs, keeps small sets on one runner, and caps large sets', async () => {
  assert.deepEqual(planFormalShards(0), { count: 0, total: 0, shards: [] });
  assert.deepEqual(planFormalShards(1), { count: 1, total: 1, shards: [1] });
  assert.deepEqual(planFormalShards(20), { count: 20, total: 1, shards: [1] });
  assert.deepEqual(planFormalShards(21), { count: 21, total: 2, shards: [1, 2] });
  assert.deepEqual(planFormalShards(45), { count: 45, total: 3, shards: [1, 2, 3] });
  assert.deepEqual(planFormalShards(328), { count: 328, total: 4, shards: [1, 2, 3, 4] });
  assert.throws(() => planFormalShards(-1), /non-negative integer/);
  assert.throws(() => planFormalShards(10, { perShard: 0 }), /positive integer/);
  assert.throws(() => planFormalShards(10, { maxShards: 0 }), /positive integer/);
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 500 }),
      fc.integer({ min: 1, max: 100 }),
      fc.integer({ min: 1, max: 16 }),
      (count, perShard, maxShards) => {
        const plan = planFormalShards(count, { perShard, maxShards });
        assert.equal(plan.count, count);
        assert.equal(plan.shards.length, plan.total);
        if (count === 0) {
          assert.equal(plan.total, 0);
        } else {
          assert.ok(plan.total >= 1 && plan.total <= maxShards);
          if (count <= perShard) assert.equal(plan.total, 1);
          if (plan.total < maxShards) assert.ok(plan.total * perShard >= count);
        }
        assert.deepEqual(
          plan.shards,
          Array.from({ length: plan.total }, (_, i) => i + 1),
        );
      },
    ),
    { numRuns: 100 },
  );
});

const FRAME = ['---- MODULE Frame ----', 'VARIABLES n', 'Next == step', '====', 'INVARIANTS', '  small'].join(
  '\n',
);

const run = (over: Partial<ModelRun> = {}): ModelRun => ({
  status: 0,
  signal: null,
  stdout: FRAME,
  stderr: '',
  ...over,
});

test('a finished run holds, and a broken rule is violated', () => {
  assert.equal(judgeRun(run()).verdict, 'holds');
  assert.equal(judgeRun(run({ status: 12 })).verdict, 'violated');
  // The trace was printed before the process was stopped.
  const traced = run({ status: null, signal: 'SIGKILL', stderr: 'Error: Invariant small is violated.' });
  assert.equal(judgeRun(traced).verdict, 'violated');
});

test('a run that ran out of time or memory is inconclusive, with the reason', () => {
  const cases: ReadonlyArray<readonly [Partial<ModelRun>, RegExp]> = [
    [{ status: null, signal: 'SIGKILL', timedOutAfterSeconds: 120 }, /time limit of 120 s/],
    [{ status: null, signal: 'SIGKILL' }, /killed by SIGKILL/],
    [{ status: 137 }, /exit status 137/],
    [{ status: 1, stderr: 'FATAL: JavaScript heap out of memory' }, /out of memory/],
  ];
  for (const [over, reason] of cases) {
    const judged = judgeRun(run(over));
    assert.equal(judged.verdict, 'inconclusive');
    assert.match(judged.reasons.join(), reason);
  }
});

test('a model that cannot load, skips an export, or narrows a bound is invalid', () => {
  assert.equal(judgeRun(run({ status: 75 })).verdict, 'invalid');
  assert.equal(judgeRun(run({ stdout: `tla-ts calls no step\n${FRAME}` })).verdict, 'invalid');
  const narrowed = run({ timedOutAfterSeconds: 5, stdout: 'tla-ts calls step with numbers as 0..1' });
  assert.equal(judgeRun(narrowed).verdict, 'invalid');
  assert.equal(judgeRun(run({ stdout: '' })).verdict, 'invalid');
});

test('a run that was cut off is never reported as holding', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        status: fc.option(fc.integer({ min: 0, max: 255 })),
        signal: fc.option(fc.constantFrom('SIGKILL', 'SIGTERM', 'SIGABRT')),
        stdout: fc.constantFrom('', FRAME),
        stderr: fc.string(),
      }),
      fc.option(fc.integer({ min: 1, max: 600 }), { nil: undefined }),
      (base, seconds) => {
        const cut = seconds !== undefined || base.status === null;
        const judged = judgeRun({
          ...base,
          ...(seconds === undefined ? {} : { timedOutAfterSeconds: seconds }),
        });
        if (cut) assert.notEqual(judged.verdict, 'holds');
      },
    ),
    { numRuns: 300 },
  );
});

test('the report names what broke and what did not finish', () => {
  const results: ModelResult[] = [
    { model: 'a.tla.ts', seconds: 1, ...judgeRun(run()) },
    { model: 'b.tla.ts', seconds: 9, ...judgeRun(run({ status: 12 })) },
    { model: 'c.tla.ts', seconds: 5, ...judgeRun(run({ status: 137 })) },
  ];
  const text = reportLines(results).join('\n');
  assert.match(text, /3 model\(s\): 1 hold, 1 violated, 0 invalid, 1 inconclusive \(not passed\)/);
  assert.match(text, /checked 3 models; 1 failed; 1 inconclusive/);
  assert.match(reportMarkdown(results), /\| inconclusive \| `c\.tla\.ts` \|/);
  assert.doesNotMatch(reportMarkdown(results), /\| holds \|/);
});

/** A tiny repository: one model that imports, one that only cites its source. */
async function fixtureRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-formal-affected-'));
  const files: Record<string, string> = {
    'packages/demo/src/a.ts': "export * from './b.ts';\n",
    'packages/demo/src/b.ts': 'export const b = 1;\n',
    'packages/demo/src/copied.ts': 'export const copied = 1;\n',
    'packages/demo/src/shape.ts': "export type Shape = 'a' | 'b';\n",
    'packages/demo/formal/direct.tla.ts':
      "import type { Shape } from '../src/shape.ts';\nimport { b } from '../src/a.ts';\nimport { gone } from '../src/gone.ts';\nexport const x: Shape | number = b + gone;\n",
    'packages/demo/formal/mirror.tla.ts':
      '/** MODELED — a copy of `src/copied.ts`. */\nexport const y = 1;\n',
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const DIRECT = 'packages/demo/formal/direct.tla.ts';
const MIRROR = 'packages/demo/formal/mirror.tla.ts';

test('a change selects the models that import it, its types, or a file they cite', async () => {
  const root = await fixtureRepo();
  try {
    const pick = (...changed: string[]) => affectedModels(root, [DIRECT, MIRROR], changed);
    assert.deepEqual(pick('packages/demo/src/b.ts'), [DIRECT]);
    assert.deepEqual(pick('packages/demo/src/shape.ts'), [DIRECT]);
    assert.deepEqual(pick('packages/demo/src/gone.ts'), [DIRECT]);
    assert.deepEqual(pick('packages/demo/src/copied.ts'), [MIRROR]);
    assert.deepEqual(pick(MIRROR), [MIRROR]);
    assert.deepEqual(pick('packages/demo/README.md'), []);
    assert.deepEqual(pick('scripts/run-formal.ts'), [DIRECT, MIRROR]);
    assert.deepEqual(
      citedSources(MIRROR, "// see src/copied.ts and packages/other/src/x.tsx\nconst f = 'src/fixture.ts';"),
      ['packages/demo/src/copied.ts', 'packages/other/src/x.tsx'],
    );
    assert.deepEqual(citedSources(MIRROR, '/**\n * mirrors src/ui/{one,\n * two}.tsx\n */'), [
      'packages/demo/src/ui/one.tsx',
      'packages/demo/src/ui/two.tsx',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('formal base resolution carries over canceled and failed pushes until formal passes', async () => {
  assert.equal(runFormalPassed([]), false);
  assert.equal(runFormalPassed([{ name: 'verify', status: 'completed', conclusion: 'success' }]), false);
  assert.equal(
    runFormalPassed([
      { name: 'formal-plan', status: 'completed', conclusion: 'success' },
      { name: 'formal (1)', status: 'completed', conclusion: 'cancelled' },
    ]),
    false,
  );
  assert.equal(
    runFormalPassed([
      { name: 'formal-plan', status: 'completed', conclusion: 'success' },
      { name: 'formal (1)', status: 'completed', conclusion: 'success' },
      { name: 'formal (2)', status: 'completed', conclusion: 'skipped' },
    ]),
    true,
  );

  // Skips current run, canceled run, and failed-formal run; picks older run where formal passed even if Windows failed.
  const runs = [
    { id: 104, head_sha: 'sha_curr', status: 'completed', conclusion: 'success' },
    { id: 103, head_sha: 'sha_cancel', status: 'completed', conclusion: 'cancelled' },
    { id: 102, head_sha: 'sha_formal_fail', status: 'completed', conclusion: 'failure' },
    { id: 101, head_sha: 'sha_formal_ok', status: 'completed', conclusion: 'failure' },
    { id: 100, head_sha: 'sha_all_green', status: 'completed', conclusion: 'success' },
  ];
  const jobsByRun: Record<number, Array<{ name: string; status: string; conclusion: string | null }>> = {
    103: [
      { name: 'formal-plan', status: 'completed', conclusion: 'success' },
      { name: 'formal (1)', status: 'completed', conclusion: 'cancelled' },
    ],
    102: [
      { name: 'formal-plan', status: 'completed', conclusion: 'success' },
      { name: 'formal (1)', status: 'completed', conclusion: 'failure' },
    ],
    101: [
      { name: 'cross-platform (windows-latest)', status: 'completed', conclusion: 'failure' },
      { name: 'formal-plan', status: 'completed', conclusion: 'success' },
      { name: 'formal (1)', status: 'completed', conclusion: 'success' },
    ],
  };
  const resolved = await resolveFormalBase(
    {
      eventName: 'push',
      refName: 'main',
      repository: 'org/repo',
      currentRunId: 104,
      token: 'tok',
      fallbackSince: 'sha_cancel',
    },
    {
      isAncestor: () => true,
      fetchJson: async (url) => {
        if (url.includes('/workflows/ci.yml/runs')) return { workflow_runs: runs };
        const match = /\/runs\/(\d+)\/jobs/.exec(url);
        return { jobs: jobsByRun[Number(match?.[1])] ?? [] };
      },
    },
  );
  assert.equal(resolved.base, 'sha_formal_ok');
  assert.match(resolved.reason, /covering 2 canceled\/failed push/);

  // Pull requests keep their explicit PR base SHA untouched.
  const pr = await resolveFormalBase(
    {
      eventName: 'pull_request',
      refName: 'refs/pull/1/merge',
      repository: 'org/repo',
      currentRunId: 200,
      token: 'tok',
      fallbackSince: 'sha_pr_base',
    },
    {
      isAncestor: () => true,
      fetchJson: async () => {
        throw new Error('should not be called for PRs');
      },
    },
  );
  assert.equal(pr.base, 'sha_pr_base');

  // If no prior passing run exists (or API fails), return undefined so all models run.
  const fallback = await resolveFormalBase(
    {
      eventName: 'push',
      refName: 'main',
      repository: 'org/repo',
      currentRunId: 300,
      token: 'tok',
      fallbackSince: 'sha_before',
    },
    {
      isAncestor: () => true,
      fetchJson: async () => {
        throw new Error('network down');
      },
    },
  );
  assert.equal(fallback.base, undefined);
});
