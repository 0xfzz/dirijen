import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem as CoreStreamItem } from '@dirijen/protocol';
import { project } from '@dirijen/runtime';
import type { Block, StreamItem } from '@dirijen/web-sdk';
import { createFolder } from '../src/client/thread/fold.ts';
import { extractFileChangesFromToolCall } from '../src/client/transcript/file-change-parser.ts';
import {
  extractReadableResult,
  formatToolAction,
  resolvedKind,
  resolveToolSummary,
  summarizeToolInput,
} from '../src/client/transcript/tool-call-summary.ts';

type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
type DiffBlock = Extract<Block, { type: 'diff' }>;

test('resolveToolSummary normalizes all adapter tool call shapes consistently', () => {
  // Claude: capitalized names with no title
  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'cl_grep',
        name: 'Grep',
        status: 'ok',
        input: { pattern: 'resolveToolSummary', path: '/workspace/packages/web/src/client' },
      },
      undefined,
    ),
    { action: 'Search', target: 'resolveToolSummary' },
  );

  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'cl_mcp',
        name: 'mcp__github__get_issue',
        status: 'ok',
        input: { description: 'Fetch issue #42' },
      },
      undefined,
    ),
    { action: 'github / get_issue', target: 'Fetch issue #42' },
  );

  // Codex: shell with title === command, and multi-file apply_patch with linked diffs
  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'cdx_sh',
        name: 'shell',
        kind: 'execute',
        title: 'npm test',
        input: { command: 'npm test' },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Shell', target: 'npm test' },
  );

  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'cdx_patch',
        name: 'apply_patch',
        kind: 'edit',
        locations: [{ path: '/repo/workspace/src/a.ts' }, { path: '/repo/workspace/src/b.ts' }],
        status: 'ok',
      },
      '/repo/workspace/src/a.ts',
      2,
    ),
    { action: 'Patch', target: '…/workspace/src/a.ts (+1 file)' },
  );

  // OpenCode: bare path title for read, descriptive vs command title for bash
  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'oc_read',
        name: 'read',
        kind: 'read',
        title: 'tmp/opencode-acp-probe/work/.env',
        input: { filePath: '/tmp/opencode-acp-probe/work/.env' },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Read', target: '…/opencode-acp-probe/work/.env' },
  );

  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'oc_bash_desc',
        name: 'bash',
        kind: 'execute',
        title: 'Verify file contents',
        input: { command: 'cat /tmp/probe.txt', description: 'Verify file contents' },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Verify file contents', target: 'cat /tmp/probe.txt' },
  );

  // Agy: `File <path>`, `Run ask_question`, `run_command` with CommandLine
  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'agy_read',
        name: 'read_file',
        kind: 'read',
        title: 'File packages/web/src/client/transcript/tool-call-block.tsx',
        input: { Path: '/workspace/packages/web/src/client/transcript/tool-call-block.tsx' },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Read', target: '…/client/transcript/tool-call-block.tsx' },
  );

  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'agy_q',
        name: 'ask_question',
        kind: 'other',
        title: 'Run ask_question',
        input: { questions: [{ question: 'Which DB?' }] },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Question', target: 'Which DB?' },
  );

  assert.deepEqual(
    resolveToolSummary(
      {
        type: 'tool_call',
        id: 'agy_cmd',
        name: 'run_command',
        kind: 'execute',
        title: 'ls -la',
        input: { CommandLine: 'ls -la', toolSummary: 'List directory' },
        status: 'ok',
      },
      undefined,
    ),
    { action: 'Shell', target: 'ls -la' },
  );

  // Pi: lowercase names + stringified JSON recovery
  assert.equal(formatToolAction('ls'), 'List');
  assert.equal(resolvedKind(undefined, 'TodoWrite'), 'think');
  assert.equal(resolvedKind(undefined, 'list_dir'), 'read');
  assert.equal(resolvedKind(undefined, 'delete_file'), 'delete');
  assert.equal(
    summarizeToolInput('{"rawInput":{"file_path":"/repo/src/main.ts"}}', 'read', 'read'),
    '/repo/src/main.ts',
  );
});

test('extractReadableResult unwraps Claude, ACP, Codex, and Agy tool result envelopes', () => {
  assert.equal(
    extractReadableResult([
      { type: 'text', text: 'line 1' },
      { type: 'text', text: 'line 2' },
    ]),
    'line 1\nline 2',
  );
  assert.equal(
    extractReadableResult([{ type: 'content', content: { type: 'text', text: 'hi-acp' } }]),
    'hi-acp',
  );
  assert.equal(
    extractReadableResult({ output: 'hi-acp', metadata: { output: 'hi-acp', exit: 0, truncated: false } }),
    'hi-acp',
  );
  assert.equal(extractReadableResult({ exitCode: 2, output: 'boom' }), 'boom\n[exit code 2]');
  assert.deepEqual(extractReadableResult({ hits: 3 }), { hits: 3 });

  // Metadata-only wrapper merged with ACP content: the text lives in
  // `content`, and the nested exit code still annotates a failure.
  assert.equal(
    extractReadableResult({
      metadata: { truncated: false },
      content: [{ type: 'content', content: { type: 'text', text: '1: hello from a.txt' } }],
    }),
    '1: hello from a.txt',
  );
  assert.equal(
    extractReadableResult({
      metadata: { status: 'completed', truncated: false, exit: 0 },
      content: [{ type: 'content', content: { type: 'text', text: 'listing done\n' } }],
    }),
    'listing done\n',
  );
  assert.equal(
    extractReadableResult({
      metadata: { exit: 3 },
      content: [{ type: 'content', content: { type: 'text', text: 'boom' } }],
    }),
    'boom\n[exit code 3]',
  );
  // Diff content is not plain text: leave the envelope for the diff surface.
  const diffResult = {
    metadata: { files: [{ file: 'a.ts', status: 'modified' }] },
    content: [
      { type: 'content', content: { type: 'text', text: 'Edited a.ts' } },
      { type: 'diff', path: '/w/a.ts', oldText: 'a', newText: 'b' },
    ],
  };
  assert.deepEqual(extractReadableResult(diffResult), diffResult);
});

test('extractFileChangesFromToolCall includes linked Codex diff blocks and converts creates to writes', () => {
  const call: ToolCallBlock = {
    type: 'tool_call',
    id: 'f1',
    name: 'apply_patch',
    kind: 'edit',
    locations: [{ path: '/w/a.ts' }, { path: '/w/b.ts' }],
    status: 'ok',
  };
  const diffs: DiffBlock[] = [
    { type: 'diff', toolId: 'f1', path: '/w/a.ts', change: 'edit', unified: '@@ -1 +1 @@\n-old\n+new' },
    { type: 'diff', toolId: 'f1', path: '/w/b.ts', change: 'create', unified: '+export const x = 1;' },
  ];

  const entries = extractFileChangesFromToolCall(call, undefined, diffs);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.mode, 'edit');
  assert.equal(entries[0]?.addedLines, 1);
  assert.equal(entries[0]?.removedLines, 1);
  assert.equal(entries[1]?.mode, 'write');
  assert.equal(entries[1]?.content, 'export const x = 1;');
  assert.equal(entries[1]?.addedLines, 1);
});

test('live fold preserves title on result-only tools and avoids clobbering input with empty objects', () => {
  const folder = createFolder([]);
  const apply = (event: Extract<StreamItem, { stream: 'agent' }>['event'], seq: number) =>
    folder.apply({
      stream: 'agent',
      seq,
      at: 1000 + seq,
      sessionId: 's1',
      adapterId: 'opencode',
      parentSessionId: null,
      turnId: 't1',
      event,
    });

  apply(
    {
      type: 'tool.call',
      id: 'c1',
      name: 'read',
      kind: 'read',
      locations: [{ path: '/w/.env' }],
      input: { filePath: '/w/.env' },
    },
    1,
  );
  apply(
    {
      type: 'tool.result',
      id: 'c1',
      status: 'ok',
      input: {},
      locations: [],
      title: 'w/.env',
      result: 'KEY=1',
    },
    2,
  );
  apply(
    {
      type: 'tool.result',
      id: 'c2',
      status: 'ok',
      name: 'edit',
      title: 'src/a.ts',
      input: { filePath: 'src/a.ts' },
      result: 'ok',
    },
    3,
  );

  const blocks = folder.messages()[0]?.blocks;
  assert.equal(blocks?.[0]?.type, 'tool_call');
  if (blocks?.[0]?.type === 'tool_call') {
    assert.deepEqual(blocks[0].input, { filePath: '/w/.env' });
    assert.deepEqual(blocks[0].locations, [{ path: '/w/.env' }]);
    assert.equal(blocks[0].title, 'w/.env');
  }
  assert.equal(blocks?.[1]?.type, 'tool_call');
  if (blocks?.[1]?.type === 'tool_call') {
    assert.equal(blocks[1].name, 'edit');
    assert.equal(blocks[1].title, 'src/a.ts');
  }

  const coreProjected = project([
    {
      stream: 'agent',
      seq: 1,
      at: 1001,
      sessionId: 's1',
      adapterId: 'opencode',
      parentSessionId: null,
      turnId: 't1',
      event: {
        type: 'tool.call',
        id: 'c1',
        name: 'read',
        kind: 'read',
        locations: [{ path: '/w/.env' }],
        input: { filePath: '/w/.env' },
      },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 1002,
      sessionId: 's1',
      adapterId: 'opencode',
      parentSessionId: null,
      turnId: 't1',
      event: {
        type: 'tool.result',
        id: 'c1',
        status: 'ok',
        input: {},
        locations: [],
        title: 'w/.env',
        result: 'KEY=1',
      },
    },
    {
      stream: 'agent',
      seq: 3,
      at: 1003,
      sessionId: 's1',
      adapterId: 'opencode',
      parentSessionId: null,
      turnId: 't1',
      event: {
        type: 'tool.result',
        id: 'c2',
        status: 'ok',
        name: 'edit',
        title: 'src/a.ts',
        input: { filePath: 'src/a.ts' },
        result: 'ok',
      },
    },
  ] satisfies CoreStreamItem[]);
  assert.deepEqual(JSON.parse(JSON.stringify(coreProjected[0]?.blocks)), JSON.parse(JSON.stringify(blocks)));
});
