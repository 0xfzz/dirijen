import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ensureToolActivity,
  finalizeToolBlockActivity,
  foldDiffIntoToolBlock,
  formatMcpToolName,
  isMcpToolName,
  mergeToolActivity,
  mergeToolCallBlock,
  parseMcpToolName,
  type ToolCallBlockLike,
} from '@dirijen/protocol';

test('MCP tool identifiers parse into dynamic server/tool labels', () => {
  assert.deepEqual(parseMcpToolName('mcp__acme_inventory__reserve_item'), {
    server: 'acme_inventory',
    tool: 'reserve_item',
  });
  assert.equal(formatMcpToolName('mcp__acme_inventory__reserve_item'), 'acme_inventory / reserve_item');
  assert.equal(formatMcpToolName('mcp__server__read__file'), 'server / read_file');
  assert.equal(formatMcpToolName('mcp:tracker:list_issues'), 'tracker / list_issues');
  assert.equal(isMcpToolName('MCP__Docs__search'), true);
  assert.equal(isMcpToolName('mcp__malformed'), true);
  assert.equal(formatMcpToolName('mcp__malformed'), undefined);
  assert.equal(isMcpToolName('bash'), false);
  assert.equal(formatMcpToolName('bash'), undefined);
});

test('mergeToolActivity preserves specific operation, label, subject, input, and nativeName', () => {
  const merged = mergeToolActivity(
    {
      operation: 'mcp',
      label: 'srv / fetch',
      nativeName: 'wrapper_tool',
      subject: { type: 'text', text: 'item-1' },
      input: { id: 'item-1' },
      facts: [{ label: 'Server', value: 'srv', mono: true }],
    },
    {
      operation: 'shell',
      nativeName: '',
      subject: { type: 'none' },
      input: {},
      content: [{ type: 'text', text: 'ok' }],
    },
  );
  assert.equal(merged?.operation, 'mcp');
  assert.equal(merged?.label, 'srv / fetch');
  assert.equal(merged?.nativeName, 'wrapper_tool');
  assert.deepEqual(merged?.subject, { type: 'text', text: 'item-1' });
  assert.deepEqual(merged?.input, { id: 'item-1' });
  assert.deepEqual(merged?.content, [{ type: 'text', text: 'ok' }]);

  // An explicit patch carrying a label with the same or upgraded operation updates it.
  const relabeled = mergeToolActivity(
    { operation: 'mcp', label: 'raw_mcp', nativeName: 'wrapper_tool' },
    { operation: 'mcp', label: 'srv / fetch' },
  );
  assert.equal(relabeled?.label, 'srv / fetch');
});

test('ensureToolActivity, finalizeToolBlockActivity, and foldDiffIntoToolBlock stay harness-agnostic and idempotent', () => {
  const legacy: ToolCallBlockLike = {
    type: 'tool_call',
    id: 'tc_1',
    name: 'mcp__docs__search',
    input: { query: 'auth' },
    status: 'failed',
    result: 'permission denied',
    output: 'permission denied\n',
  };
  const activity = finalizeToolBlockActivity(legacy);
  assert.equal(activity.operation, 'mcp');
  assert.equal(activity.label, 'docs / search');
  assert.deepEqual(activity.input, { query: 'auth' });
  assert.equal(activity.error, 'permission denied');
  assert.equal(activity.content, undefined, 'duplicate output matching error is suppressed');

  const again = finalizeToolBlockActivity({ ...legacy, activity });
  assert.deepEqual(again, activity);

  const editBlock: ToolCallBlockLike = {
    type: 'tool_call',
    id: 'tc_2',
    name: 'edit',
    input: { path: '/workspace/a.ts' },
    status: 'in_progress',
  };
  mergeToolCallBlock(editBlock, {
    kind: 'edit',
    locations: [{ path: '/workspace/a.ts' }],
    status: 'ok',
  });
  foldDiffIntoToolBlock(editBlock, {
    toolId: 'tc_2',
    path: '/workspace/a.ts',
    change: 'edit',
    unified: '@@ -1,1 +1,2 @@\n-old\n+new\n+more',
  });
  assert.equal(editBlock.activity?.changes?.length, 1);
  assert.equal(editBlock.activity?.changes?.[0]?.addedLines, 2);
  assert.equal(editBlock.activity?.changes?.[0]?.removedLines, 1);

  // Protocol does not guess `execute -> shell` without wrapper classification or a command subject.
  const ensured = ensureToolActivity({
    type: 'tool_call',
    id: 'tc_3',
    name: 'custom_exec',
    kind: 'execute',
    input: { arg: 1 },
    status: 'ok',
  });
  assert.equal(ensured.operation, 'other');
  assert.deepEqual(ensured.input, { arg: 1 });

  // Wrapper-supplied command subject cleanly resolves to `shell`.
  const commandEnsured = ensureToolActivity({
    type: 'tool_call',
    id: 'tc_4',
    name: 'custom_exec',
    kind: 'execute',
    activity: { operation: 'other', subject: { type: 'command', command: 'echo ok' } },
    status: 'ok',
  });
  assert.equal(commandEnsured.operation, 'shell');
});

test('mergeToolActivity deduplicates declarative ToolContent blocks and keeps labeled text separate from streamed output', () => {
  const merged = mergeToolActivity(
    {
      operation: 'plan',
      content: [
        { type: 'checklist', label: 'Steps', items: [{ label: 'Design', status: 'done' }] },
        { type: 'code', label: 'Query', language: 'sql', code: 'SELECT 1' },
        { type: 'table', label: 'Rows', columns: ['id'], rows: [['1']] },
        { type: 'markdown', label: 'Summary', markdown: '**All good**' },
        { type: 'text', label: 'Note', text: 'initial' },
      ],
    },
    {
      operation: 'plan',
      content: [
        { type: 'checklist', label: 'Steps', items: [{ label: 'Design', status: 'done' }] },
        { type: 'code', label: 'Query', language: 'sql', code: 'SELECT 1' },
        { type: 'table', label: 'Rows', columns: ['id'], rows: [['1']] },
        { type: 'markdown', label: 'Summary', markdown: '**All good**' },
      ],
    },
  );
  assert.equal(merged?.content?.length, 5);

  const finalized = finalizeToolBlockActivity({
    type: 'tool_call',
    id: 'tc_5',
    name: 'custom_tool',
    status: 'ok',
    output: 'streamed output',
    activity: merged,
  });
  assert.equal(finalized.content?.length, 6);
  assert.deepEqual(finalized.content?.[4], { type: 'text', label: 'Note', text: 'initial' });
  assert.deepEqual(finalized.content?.[5], { type: 'text', text: 'streamed output' });
});
