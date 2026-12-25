import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acpInitializeParams,
  acpModelConfigOption,
  acpModelConfigSetParams,
  acpModeSetParams,
  acpSessionListParams,
  textFromAcpUpdate,
  textsFromAcpUpdate,
} from '../src/index.ts';

test('ACP update text extraction handles strings, wrapped content blocks, and rawOutput', () => {
  assert.deepEqual(
    textsFromAcpUpdate({
      content: ['plain', { text: 'own' }, { content: { text: 'nested' } }, { output: 'out' }],
      rawOutput: 'raw',
    }),
    ['plain', 'own', 'nested', 'nested', 'out', 'raw'],
  );
  assert.deepEqual(textsFromAcpUpdate({ content: 'single', rawOutput: { text: 'raw' } }), ['single', 'raw']);
  assert.deepEqual(textsFromAcpUpdate({ content: null, rawOutput: {} }), []);
  assert.equal(textFromAcpUpdate({ content: [{ text: 'a' }, 'b'] }, ''), 'ab');
  assert.equal(textFromAcpUpdate({ content: ['a', 'b'] }), 'a\nb');
});

test('ACP spec helpers agree on model config option and standard params', () => {
  const byId = acpModelConfigOption({
    configOptions: [{ id: 'model', options: [{ value: 'm1', name: 'M1' }], currentValue: 'm1' }],
  });
  assert.equal(byId?.['id'], 'model');
  const byCategory = acpModelConfigOption({
    configOptions: [
      { id: 'other', category: 'mode' },
      { id: 'x', category: 'model', options: [] },
    ],
  });
  assert.equal(byCategory?.['id'], 'x');
  assert.equal(acpModelConfigOption({ configOptions: 'nope' }), undefined);
  assert.equal(acpModelConfigOption(null), undefined);

  assert.deepEqual(acpModeSetParams({ session: 's1', mode: 'plan' }), {
    sessionId: 's1',
    modeId: 'plan',
  });
  assert.deepEqual(acpModelConfigSetParams({ session: 's1', model: 'm1' }), {
    sessionId: 's1',
    configId: 'model',
    value: 'm1',
  });
  assert.deepEqual(acpInitializeParams({ custom: true }), {
    protocolVersion: 1,
    clientCapabilities: { custom: true },
  });
  assert.deepEqual(acpSessionListParams({ cwd: '/w' }), { cwd: '/w' });
  assert.deepEqual(acpSessionListParams({ cwd: '/w', cursor: 'c' }), { cwd: '/w', cursor: 'c' });
  assert.deepEqual(acpSessionListParams(), {});
});
