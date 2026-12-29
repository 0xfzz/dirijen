import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BenchBudget,
  type BenchMetric,
  evaluateBudget,
  gateExitCode,
  makeMetric,
} from '../bench/lib/runner.ts';

function metric(value: number, budget: BenchBudget = { max: 10 }): BenchMetric {
  return makeMetric({ id: 'runtime.probe', suite: 'runtime', name: 'Probe', unit: 'ms', value, budget });
}

test('invalid gated values and invalid bounds cannot pass as ok comparisons', () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(metric(value).status, 'slow');
    assert.equal(gateExitCode([metric(value)]), 1);
  }
  const invalidBound = metric(1, { max: Number.NaN });
  assert.equal(invalidBound.status, 'slow');
  assert.equal(gateExitCode([invalidBound]), 1);
});

test('hard gates reject an empty selection and telemetry-only evidence', () => {
  assert.equal(gateExitCode([]), 1);
  assert.equal(evaluateBudget(Number.NaN, 'lower'), 'slow');
  assert.equal(evaluateBudget(1, 'lower'), 'telemetry');
  const telemetry = metric(1, {});
  assert.equal(telemetry.status, 'telemetry');
  assert.equal(gateExitCode([telemetry]), 1);
  assert.equal(gateExitCode([metric(Number.NaN, {})]), 1, 'invalid telemetry cannot hide behind a budget');
});

test('a valid budgeted measurement may pass alongside informational telemetry', () => {
  assert.equal(gateExitCode([metric(1), metric(2, {})]), 0);
  const staleInvalid = { ...metric(1), value: Number.NaN, status: 'ok' as const };
  assert.equal(gateExitCode([staleInvalid]), 1, 'persisted invalid metrics fail closed too');
  assert.equal(gateExitCode([metric(11)]), 1, 'actual budget breaches still fail');
});
