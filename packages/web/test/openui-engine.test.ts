/**
 * The OpenUI adapter: which components Dirijen offers, what parses, and what a
 * click inside a block may do.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildOpenUiSkill, OPENUI_SKILL_PATH } from '../scripts/openui-skill.ts';
import {
  OPENUI_COMPONENT_NAMES,
  OPENUI_MAX_SOURCE_CHARS,
  parseOpenUiProgram,
} from '../src/client/lib/engines/openui.tsx';
import { openUiIntent } from '../src/client/lib/engines/openui-actions.ts';
import {
  buildOpenUiPrompt,
  OPENUI_UNAVAILABLE_COMPONENTS,
} from '../src/client/lib/engines/openui-library.ts';

test('the library has OpenUI charts, tables, forms, layout and follow-ups', () => {
  for (const name of [
    'Stack',
    'LineChart',
    'BarChart',
    'PieChart',
    'RadarChart',
    'ScatterChart',
    'Table',
    'Form',
    'Tabs',
    'Steps',
    'FollowUpBlock',
  ]) {
    assert.ok(OPENUI_COMPONENT_NAMES.includes(name), name);
  }
  for (const name of OPENUI_UNAVAILABLE_COMPONENTS) {
    assert.equal(OPENUI_COMPONENT_NAMES.includes(name), false, name);
  }
});

test('the prompt gives a signature for exactly the components that draw', () => {
  const prompt = buildOpenUiPrompt();
  const signed = new Set([...prompt.matchAll(/^([A-Z][A-Za-z]+)\(/gm)].map((match) => match[1]));
  assert.deepEqual([...signed].sort(), [...OPENUI_COMPONENT_NAMES].sort());
  // Each block is drawn on its own, so the prompt must never ask for a partial one.
  assert.equal(/Inline Mode|ONLY the changed|\bQuery\b|ImageText|IconText/.test(prompt), false);
});

test('the shipped skill is the one generated from the library', () => {
  assert.equal(
    readFileSync(OPENUI_SKILL_PATH, 'utf8'),
    buildOpenUiSkill(),
    'run: bun packages/web/scripts/openui-skill.ts',
  );
});

test('every example in the skill parses with nothing unknown or unresolved', () => {
  const blocks = [...buildOpenUiSkill().matchAll(/^```openui\n([\s\S]*?)^```$/gm)];
  assert.ok(blocks.length >= 2);
  for (const [, source = ''] of blocks) {
    const result = parseOpenUiProgram(source);
    assert.ok(result?.root, source);
    assert.deepEqual(result.meta.errors, [], source);
    assert.deepEqual(result.meta.unresolved, [], source);
  }
});

test('parseOpenUiProgram enforces the source size limit', () => {
  assert.equal(parseOpenUiProgram('a'.repeat(OPENUI_MAX_SOURCE_CHARS + 1)), null);
});

test('a button drafts its message with the filled form fields', () => {
  assert.deepEqual(
    openUiIntent({
      type: 'continue_conversation',
      humanFriendlyMessage: 'Submit',
      formName: 'signup',
      formState: {
        signup: {
          plan: { value: 'pro', componentType: 'Select' },
          note: { value: '', componentType: 'Input' },
          seats: { value: 3, componentType: 'Slider' },
        },
      },
    }),
    { kind: 'draft', label: 'Submit', prompt: 'Submit\n- plan: pro\n- seats: 3' },
  );
});

test('a link button opens web URLs only', () => {
  const open = (url: string) => openUiIntent({ type: 'open_url', params: { url } });
  assert.deepEqual(open('https://example.com'), { kind: 'open', url: 'https://example.com' });
  assert.equal(open('javascript:alert(1)'), null);
});
