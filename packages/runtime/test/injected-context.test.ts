import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { nodeFileSystem } from '@dirijen/platform/fs';
import * as fc from 'fast-check';
import { capabilityInstructions } from '../src/recall/context.ts';
import { stripInjectedContext } from '../src/sessions/session/injected-context.ts';
import { createSkillAssetLoader } from '../src/skills/assets.ts';
import { createSkillRegistry } from '../src/skills/registry.ts';

const registry = createSkillRegistry(createSkillAssetLoader({ fs: nodeFileSystem }));

/** What a harness stores for a first prompt: every block the runtime can prepend. */
async function injected(): Promise<string> {
  const skill = await registry.get('dirijen-openui');
  assert.ok(skill);
  return [
    await registry.buildIndexBlock(),
    registry.renderSkillBlock(skill),
    capabilityInstructions('workspace'),
  ].join('\n\n');
}

test('a replayed user turn shows only what the person typed', async () => {
  const typed = 'just give me the graph\n\nfor <b>2026</b>';
  assert.equal(stripInjectedContext(`${await injected()}\n\n${typed}`), typed);
});

test('blocks that are turns of their own, or are not closed, stay', async () => {
  const wakeup = '<dirijen_coordination_wakeup run="r1" />';
  assert.equal(stripInjectedContext(`${await injected()}\n\n${wakeup}`), wakeup);
  assert.equal(stripInjectedContext('<dirijen_skills>\nhello'), '<dirijen_skills>\nhello');
  assert.equal(stripInjectedContext('<dirijen_skills />'), '<dirijen_skills />');
  assert.equal(stripInjectedContext('what is <dirijen_skills />?'), 'what is <dirijen_skills />?');
});

test('property: prose survives stripping, which is idempotent', async () => {
  const prefix = await injected();
  await fc.assert(
    fc.property(fc.string(), (text) => {
      const once = stripInjectedContext(text);
      assert.equal(stripInjectedContext(once), once);
      const typed = text.trimStart();
      if (typed !== '' && !typed.startsWith('<')) {
        assert.equal(stripInjectedContext(`${prefix}\n\n${typed}`), typed);
      }
    }),
  );
});
