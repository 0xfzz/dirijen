import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequest, Block } from '@dirijen/web-sdk';
import { TOOL_OPERATIONS } from '@dirijen/web-sdk';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { gatesFor } from '../src/client/attention/capabilities.ts';
import { FormCard } from '../src/client/attention/form-card.tsx';
import {
  DEFAULT_FIELD_KIND_REGISTRY,
  FIELD_KIND_DESCRIPTORS,
  type FieldKindSpec,
  fieldKindSpec,
  parseForm,
  toSubmittedValues,
} from '../src/client/display/form-field-descriptors.ts';
import {
  BLOCK_DESCRIPTORS,
  BLOCK_TYPES,
  blockDescriptorForType,
  estimateBlockHeight,
  isActiveOrFailedBlock,
  isActivityBlock,
} from '../src/client/transcript/block-descriptors.ts';
import {
  FILE_CHANGE_DESCRIPTORS,
  FILE_CHANGE_KINDS,
  fileChangeDescriptor,
  resolveFileChangeDescriptor,
} from '../src/client/transcript/file-change-descriptors.ts';
import {
  formatToolAction,
  NON_FILE_CHANGE_KINDS,
  previewKeysFor,
  titlePolicyFor,
} from '../src/client/transcript/tool-catalog.ts';
import {
  TOOL_KIND_DESCRIPTORS,
  TOOL_OPERATION_DESCRIPTORS,
  toolKindDescriptor,
  toolKindSummaryLabel,
  toolOperationSummaryLabel,
} from '../src/client/transcript/tool-descriptors.ts';
import {
  resolveToolOperationPresenter,
  TOOL_OPERATION_PRESENTERS,
} from '../src/client/transcript/tool-presenter.ts';

test('block descriptors drive rendering, activity grouping, active state, and height estimates', () => {
  assert.equal(BLOCK_TYPES.length, 13);
  assert.deepEqual([...BLOCK_TYPES].sort(), [
    'attention',
    'compaction',
    'diff',
    'error',
    'notice',
    'plan',
    'retry',
    'subagent',
    'task',
    'text',
    'thinking',
    'tool_call',
    'usage',
  ]);
  for (const type of BLOCK_TYPES) {
    const descriptor = BLOCK_DESCRIPTORS[type];
    assert.equal(descriptor.type, type);
    assert.equal(typeof descriptor.render, 'function');
    assert.equal(typeof descriptor.estimateHeight, 'function');
    assert.equal(typeof descriptor.activityGroup !== 'undefined', true);
  }
  assert.equal(blockDescriptorForType('future_block'), undefined);

  assert.equal(estimateBlockHeight({ type: 'text', text: 'a\nb' }), 48);
  assert.equal(estimateBlockHeight({ type: 'thinking', text: '' }), 32);
  assert.equal(estimateBlockHeight({ type: 'plan', steps: [{ title: 'a' }, { title: 'b' }] }), 76);
  assert.equal(estimateBlockHeight({ type: 'usage' }), 40);
  assert.equal(estimateBlockHeight({ type: 'compaction', status: 'completed' }), 40);
  assert.equal(estimateBlockHeight({ type: 'subagent', agentId: 'a1', status: 'running' }), 40);
  assert.equal(
    estimateBlockHeight({ type: 'tool_call', id: 't1', name: 'read', status: 'ok', output: 'x' }),
    36,
  );
  assert.equal(estimateBlockHeight({ type: 'diff', path: 'a.ts', unified: 'x' }), 90);
  assert.equal(estimateBlockHeight({ type: 'task', taskId: 'k1', status: 'running' }), 56);
  assert.equal(estimateBlockHeight({ type: 'notice', level: 'info', message: 'x' }), 61);
  assert.equal(estimateBlockHeight({ type: 'error', message: 'x' }), 61);
  assert.equal(estimateBlockHeight({ type: 'retry', attempt: 1, reason: 'x', willRetry: true }), 61);
  assert.equal(
    estimateBlockHeight({
      type: 'attention',
      requestId: 'r1',
      kind: 'permission',
      title: 'Allow?',
      detail: 'x',
      at: 0,
    }),
    109,
  );

  const openAttention: Block = {
    type: 'attention',
    requestId: 'r1',
    kind: 'permission',
    title: 'Allow?',
    at: 0,
  };
  const settledAttention: Block = {
    ...openAttention,
    outcome: { type: 'approved' },
  };
  assert.equal(isActivityBlock(openAttention), false);
  // A settled approval is its own receipt row, never folded into the activity summary.
  assert.equal(isActivityBlock(settledAttention), false);
  assert.equal(isActivityBlock({ type: 'tool_call', id: 't1', name: 'read', status: 'ok' }), true);
  assert.equal(isActivityBlock({ type: 'text', text: 'hi' }), false);
  assert.equal(isActiveOrFailedBlock({ type: 'tool_call', id: 't1', name: 'x', status: 'pending' }), true);
  assert.equal(isActiveOrFailedBlock({ type: 'tool_call', id: 't1', name: 'x', status: 'ok' }), false);
  assert.equal(isActiveOrFailedBlock({ type: 'task', taskId: 'k1', status: 'failed' }), true);
  assert.equal(isActiveOrFailedBlock({ type: 'subagent', agentId: 'a1', status: 'running' }), true);
  assert.equal(isActiveOrFailedBlock(settledAttention), false);
});

test('tool and file-change descriptors are exhaustive and preserve presentation labels', () => {
  assert.equal(Object.keys(TOOL_OPERATION_DESCRIPTORS).length, 16);
  assert.deepEqual(Object.keys(TOOL_OPERATION_DESCRIPTORS).sort(), [...TOOL_OPERATIONS].sort());
  for (const descriptor of Object.values(TOOL_OPERATION_DESCRIPTORS)) {
    assert.ok(descriptor.label.length > 0);
    assert.ok(descriptor.summaryLabel.length > 0);
    assert.ok(descriptor.icon.length > 0);
    assert.ok(descriptor.body.length > 0);
  }
  for (const presenter of Object.values(TOOL_OPERATION_PRESENTERS)) {
    assert.ok(presenter.icon);
    assert.equal(typeof presenter.body, 'function');
  }
  assert.equal(resolveToolOperationPresenter('future_tool').operation, 'other');
  assert.deepEqual(
    Object.values(TOOL_OPERATION_DESCRIPTORS)
      .filter((descriptor) => descriptor.fileChange)
      .map((descriptor) => descriptor.operation)
      .sort(),
    ['delete', 'edit', 'move', 'write'],
  );
  assert.equal(formatToolAction('read'), TOOL_OPERATION_DESCRIPTORS.read.label);
  assert.equal(formatToolAction('ls'), TOOL_OPERATION_DESCRIPTORS.list.label);
  assert.equal(formatToolAction('web_fetch'), TOOL_OPERATION_DESCRIPTORS.fetch.label);
  assert.equal(formatToolAction('todo_write'), TOOL_OPERATION_DESCRIPTORS.plan.label);
  assert.equal(formatToolAction('ask_question'), TOOL_OPERATION_DESCRIPTORS.question.label);

  assert.deepEqual(Object.keys(TOOL_KIND_DESCRIPTORS).sort(), [
    'delete',
    'edit',
    'execute',
    'fetch',
    'move',
    'other',
    'read',
    'search',
    'think',
  ]);
  assert.equal(toolKindDescriptor('execute').operation, 'shell');
  assert.equal(toolKindDescriptor('think').summaryLabel, 'plan');
  assert.equal(toolKindSummaryLabel('execute'), 'shell');
  assert.equal(toolOperationSummaryLabel('web_search'), 'web search');
  assert.deepEqual([...NON_FILE_CHANGE_KINDS].sort(), ['execute', 'fetch', 'read', 'search', 'think']);
  const executePreview = previewKeysFor(undefined, 'bash');
  assert.equal(executePreview, TOOL_KIND_DESCRIPTORS.execute.previewKeys);
  assert.ok(executePreview.includes('command'));
  assert.equal(titlePolicyFor('read'), 'file');
  assert.equal(titlePolicyFor('execute'), 'command');
  assert.equal(titlePolicyFor('search'), undefined);

  assert.deepEqual(Object.keys(FILE_CHANGE_DESCRIPTORS).sort(), ['create', 'delete', 'edit', 'move']);
  assert.deepEqual([...FILE_CHANGE_KINDS].sort(), ['create', 'delete', 'edit', 'move']);
  assert.equal(fileChangeDescriptor('create').label, 'added');
  assert.equal(fileChangeDescriptor('create').badgeVariant, 'success-subtle');
  assert.equal(fileChangeDescriptor('edit').label, 'edited');
  assert.equal(fileChangeDescriptor('edit').badgeVariant, 'info-subtle');
  assert.equal(fileChangeDescriptor('delete').label, 'deleted');
  assert.equal(fileChangeDescriptor('delete').badgeVariant, 'destructive-subtle');
  assert.equal(fileChangeDescriptor('move').label, 'moved');
  assert.equal(fileChangeDescriptor('move').badgeVariant, 'outline');
  assert.equal(resolveFileChangeDescriptor(undefined).label, 'changed');
  assert.equal(resolveFileChangeDescriptor(undefined).badgeVariant, 'outline');
  assert.equal(resolveFileChangeDescriptor('future_change').label, 'changed');
});

test('form field descriptors drive parsing, initial values, validation, and submission', () => {
  assert.deepEqual(Object.keys(FIELD_KIND_DESCRIPTORS).sort(), [
    'array',
    'boolean',
    'enum',
    'integer',
    'multi-enum',
    'number',
    'string',
  ]);
  assert.equal(fieldKindSpec('boolean'), FIELD_KIND_DESCRIPTORS.boolean);

  const schema = {
    type: 'object',
    required: ['flag'],
    properties: {
      choice: { type: 'string', enum: ['a', 'b'], title: 'Choice' },
      flag: { type: 'boolean', default: false },
      count: { type: 'integer', default: 3 },
      ratio: { type: 'number', minimum: 0 },
      tags: { type: 'array', default: ['x', 'zzz'], items: { type: 'string', enum: ['x', 'y'] } },
      notes: { type: 'array' },
      name: { type: 'string', format: 'email', title: 'Email' },
    },
  };
  const parsed = parseForm(schema);
  assert.ok(parsed !== null);
  const byKey = new Map(parsed.fields.map((field) => [field.key, field]));
  assert.equal(byKey.get('choice')?.kind, 'enum');
  assert.deepEqual(byKey.get('choice')?.options, ['a', 'b']);
  assert.equal(byKey.get('flag')?.kind, 'boolean');
  assert.equal(byKey.get('count')?.kind, 'integer');
  assert.equal(byKey.get('ratio')?.kind, 'number');
  assert.equal(byKey.get('tags')?.kind, 'multi-enum');
  assert.deepEqual(byKey.get('tags')?.options, ['x', 'y']);
  assert.equal(byKey.get('notes')?.kind, 'array');
  assert.equal(byKey.get('name')?.kind, 'string');
  assert.equal(parseForm({ unsupported: true }), null);

  const flag = byKey.get('flag');
  const count = byKey.get('count');
  const tags = byKey.get('tags');
  const notes = byKey.get('notes');
  assert.ok(flag && count && tags && notes);
  assert.equal(fieldKindSpec('boolean').initialValue(flag), false);
  assert.deepEqual(fieldKindSpec('boolean').parse(flag, true), { include: true, value: true });
  assert.equal(fieldKindSpec('boolean').validate(flag, false), null);
  assert.equal(fieldKindSpec('integer').initialValue(count), '3');
  assert.deepEqual(fieldKindSpec('integer').parse(count, '42'), { include: true, value: 42 });
  assert.deepEqual(fieldKindSpec('integer').parse(count, ''), { include: false });
  assert.equal(fieldKindSpec('integer').validate(count, '2.5'), 'Enter a whole number.');
  assert.deepEqual(fieldKindSpec('multi-enum').initialValue(tags), ['x']);
  assert.deepEqual(fieldKindSpec('array').parse(notes, ' a \n\n b '), {
    include: true,
    value: ['a', 'b'],
  });

  const values = {
    choice: 'a',
    flag: false,
    count: '42',
    ratio: '1.5',
    tags: ['x'],
    notes: 'a\nb',
    name: 'user@example.com',
  };
  assert.deepEqual(toSubmittedValues(parsed.fields, values, DEFAULT_FIELD_KIND_REGISTRY), {
    choice: 'a',
    flag: false,
    count: 42,
    ratio: 1.5,
    tags: ['x'],
    notes: ['a', 'b'],
    name: 'user@example.com',
  });
});

test('synthetic form field descriptors register without core switch edits', () => {
  const schema = {
    type: 'object',
    properties: {
      tint: { type: 'string', format: 'color', title: 'Tint', default: '#AbCdEf' },
    },
  };
  const defaultParsed = parseForm(schema);
  assert.ok(defaultParsed !== null);
  assert.equal(defaultParsed.fields[0]?.kind, 'string');
  assert.throws(() => DEFAULT_FIELD_KIND_REGISTRY.descriptor('color'));

  const colorSpec: FieldKindSpec = {
    kind: 'color',
    label: 'Color',
    precedence: 70,
    matches: ({ raw, declaredType }) => declaredType === 'string' && raw['format'] === 'color',
    initialValue: (field) =>
      typeof field.defaultValue === 'string' ? field.defaultValue.toUpperCase() : '#000000',
    parse: (_field, value) =>
      typeof value === 'string' && value !== ''
        ? { include: true, value: value.toUpperCase() }
        : { include: false },
    validate: (_field, value) =>
      typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? null : 'Enter a hex color.',
    render: (props) => h('div', { 'data-color-field': 'true' }, props.field.label),
    focusId: (controlId) => `${controlId}-color`,
  };
  const registry = DEFAULT_FIELD_KIND_REGISTRY.register(colorSpec);
  const parsed = parseForm(schema, registry);
  assert.ok(parsed !== null);
  const field = parsed.fields[0];
  assert.ok(field !== undefined);
  assert.equal(field.kind, 'color');
  assert.equal(registry.descriptor('color'), colorSpec);
  assert.equal(colorSpec.initialValue(field), '#ABCDEF');
  assert.deepEqual(colorSpec.parse(field, '#ff0000'), { include: true, value: '#FF0000' });
  assert.equal(colorSpec.validate(field, 'bad'), 'Enter a hex color.');
  assert.equal(colorSpec.validate(field, '#ff0000'), null);

  const request: AttentionRequest = {
    id: 'att_color',
    sessionId: 'ses_color',
    generation: 1,
    kind: 'form',
    title: 'Pick a tint',
    canDefer: false,
    createdAt: 1_700_000_000_000,
    schema,
  };
  const html = renderToStaticMarkup(
    h(FormCard, {
      request,
      gates: gatesFor(undefined),
      answer: () => {},
      busy: false,
      fieldRegistry: registry,
    }),
  );
  assert.match(html, /data-color-field="true"/);
  assert.match(html, /Tint/);
  assert.match(html, /Submit form/);
});
