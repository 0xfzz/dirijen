/**
 * Manifest contract checks: a range nobody can evaluate fails instead of loading permissively,
 * unknown keys are reported, and the `agent` block is validated (plan T-08, DEC-04).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { agentManifestProblems } from '../src/plugins/agent-manifest.ts';
import { unknownManifestKeys, validatePluginManifest } from '../src/plugins/manifest.ts';
import { isValidSemverRange } from '../src/plugins/semver.ts';

const base = { id: 'probe', displayName: 'Probe', apiVersion: '^2.0.0' };

test('an apiVersion that is not a semver range fails validation, a real one passes', () => {
  for (const bad of ['^^1', 'abc', '1.2.3.4', '~', 'latest']) {
    const problems = validatePluginManifest({ ...base, apiVersion: bad });
    assert.ok(
      problems.some((p) => p.includes('apiVersion')),
      `expected '${bad}' to be rejected`,
    );
  }
  for (const good of ['*', '^2.0.0', '>=1.0.0 <3.0.0', '1.x || 2.x', '2.0.0']) {
    assert.deepEqual(validatePluginManifest({ ...base, apiVersion: good }), [], `expected '${good}' to pass`);
  }
});

test('isValidSemverRange never throws and agrees with validation on arbitrary text', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 24 }), (text) => {
      const valid = isValidSemverRange(text);
      const problems = validatePluginManifest({ ...base, apiVersion: text });
      const rangeProblem = problems.some((p) => p.includes('apiVersion'));
      assert.equal(rangeProblem, !valid || text.trim() === '');
    }),
  );
});

test('unknown manifest keys are listed; every known key is not', () => {
  assert.deepEqual(unknownManifestKeys({ ...base, capabilites: ['storage:kv'], colour: 'red' }), [
    'capabilites',
    'colour',
  ]);
  const everyKnown = {
    ...base,
    description: 'd',
    version: '1.0.0',
    layer: 'user',
    priority: 1,
    requires: [],
    after: [],
    before: [],
    server: './dist/server.js',
    client: './dist/client.js',
    styles: './dist/styles.css',
    capabilities: ['agent:tools'],
    settingsSchema: { type: 'object', properties: {} },
    agent: { claims: ['tasks.board'], useWhen: 'Do tasks.' },
  };
  assert.deepEqual(unknownManifestKeys(everyKnown), []);
  assert.deepEqual(validatePluginManifest(everyKnown), []);
});

test('the agent block needs agent:tools, a valid claim and single-line text', () => {
  const caps = ['agent:tools'];
  const good = { claims: ['tasks.board'], useWhen: 'Track tasks.', avoidWhen: 'Your checklist.' };
  assert.deepEqual(agentManifestProblems(good, caps), []);
  assert.deepEqual(agentManifestProblems(undefined, undefined), []);
  assert.match(agentManifestProblems(good, [])[0] ?? '', /agent:tools/);
  assert.match(agentManifestProblems({ ...good, claims: ['Tasks'] }, caps).join(), /invalid job ids/);
  assert.match(agentManifestProblems({ ...good, claims: [] }, caps).join(), /1 to 8/);
  assert.match(agentManifestProblems({ ...good, claims: ['a.b', 'a.b'] }, caps).join(), /repeat/);
  assert.match(agentManifestProblems({ ...good, useWhen: 'two\nlines' }, caps).join(), /single line/);
  assert.match(agentManifestProblems({ ...good, useWhen: 'x'.repeat(201) }, caps).join(), /at most 200/);
  assert.match(agentManifestProblems({ ...good, extra: 1 }, caps).join(), /unknown keys: extra/);
  assert.match(agentManifestProblems('nope', caps).join(), /must be an object/);
});
