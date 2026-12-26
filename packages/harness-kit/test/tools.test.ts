import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AgentEvent, mergeToolActivity } from '@dirijen/protocol';
import {
  checklistFromItems,
  classifyTool,
  codeBlockFromInput,
  extractToolContent,
  normalizeToolEvent,
  reconcileToolHistoryBlock,
  redactInlineBinary,
  summarizeUnifiedDiff,
  type ToolNormalizerSpec,
  toolFileChangesFromInput,
  toolFileChangesFromResult,
} from '../src/tools/index.ts';

test('normalizeToolEvent attaches canonical activity for generic and spec-mapped calls/results', () => {
  const spec: ToolNormalizerSpec = {
    classify: ({ name }) => (name === 'read' ? { operation: 'read', label: 'Read' } : undefined),
  };
  const call: AgentEvent = {
    type: 'tool.call',
    id: 'c1',
    name: 'read',
    locations: [{ path: '/workspace/a.ts', line: 3 }],
    input: { file_path: '/workspace/a.ts' },
  };
  const normalizedCall = normalizeToolEvent(call, spec);
  assert.equal(normalizedCall.type, 'tool.call');
  if (normalizedCall.type === 'tool.call') {
    assert.equal(normalizedCall.activity?.operation, 'read');
    assert.equal(normalizedCall.activity?.label, 'Read');
    assert.deepEqual(normalizedCall.activity?.subject, { type: 'file', path: '/workspace/a.ts', line: 3 });
  }
  const result: AgentEvent = {
    type: 'tool.result',
    id: 'c1',
    status: 'ok',
    result: { output: 'hello', exitCode: 0 },
  };
  const normalizedResult = normalizeToolEvent(result, spec);
  if (normalizedResult.type === 'tool.result') {
    assert.deepEqual(normalizedResult.activity?.content, [{ type: 'text', text: 'hello' }]);
    assert.deepEqual(normalizedResult.activity?.facts, [{ label: 'Exit code', value: '0', mono: true }]);
    assert.equal(normalizedResult.activity?.nativeName, undefined, 'title must not pollute nativeName');
  }
  assert.equal(classifyTool({ name: 'unknown', kind: 'execute' }).operation, 'other');
  assert.equal(
    classifyTool({ name: 'unknown', kind: 'execute', input: { command: 'ls' } }).operation,
    'shell',
  );
  assert.equal(classifyTool({ name: 'shell', kind: 'execute' }).operation, 'shell');

  // Standalone tool.result runs describeInput/subject/input normalization symmetrically.
  const standaloneResult = normalizeToolEvent(
    {
      type: 'tool.result',
      id: 'c_sym',
      name: 'read',
      title: 'Read a.ts',
      status: 'ok',
      input: { file_path: '/workspace/a.ts' },
      result: 'file body',
    },
    spec,
  );
  assert.equal(standaloneResult.type, 'tool.result');
  if (standaloneResult.type === 'tool.result') {
    assert.equal(standaloneResult.activity?.operation, 'read');
    assert.equal(standaloneResult.activity?.nativeName, 'read');
    assert.deepEqual(standaloneResult.activity?.subject, { type: 'file', path: '/workspace/a.ts' });
    assert.deepEqual(standaloneResult.activity?.input, { file_path: '/workspace/a.ts' });
    assert.deepEqual(standaloneResult.activity?.content, [{ type: 'text', text: 'file body' }]);
  }
});

test('tool content extraction converts image blocks to transient media inputs', () => {
  const base64 = 'A'.repeat(600);
  const content = extractToolContent([
    { type: 'text', text: 'see image' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
    { type: 'image', data: base64, mimeType: 'image/jpeg' },
  ]);
  assert.equal(content.length, 3);
  assert.deepEqual(content[0], { type: 'text', text: 'see image' });
  assert.deepEqual(content[1], { type: 'media', media: { mediaType: 'image/png', data: base64 } });
  assert.deepEqual(content[2], { type: 'media', media: { mediaType: 'image/jpeg', data: base64 } });
  const redacted = JSON.stringify(redactInlineBinary({ result: content[1] }));
  assert.equal(redacted.includes(base64), false);
});

test('edit input/result maps to canonical file changes and activity merge is monotonic/idempotent', () => {
  const spec: ToolNormalizerSpec = {
    classify: ({ name }) => (name === 'edit' ? { operation: 'edit' } : undefined),
  };
  const call: AgentEvent = {
    type: 'tool.call',
    id: 'c2',
    name: 'edit',
    input: { file_path: '/workspace/a.ts', old_string: 'old', new_string: 'new' },
  };
  const once = normalizeToolEvent(call, spec);
  const twice = normalizeToolEvent(once, spec);
  assert.deepEqual(twice, once, 'normalization is idempotent');
  if (once.type === 'tool.call') {
    assert.equal(once.activity?.operation, 'edit');
    assert.ok((once.activity?.changes?.length ?? 0) >= 1);
    assert.match(once.activity?.changes?.[0]?.unified ?? '', /\+new/);
  }
  const merged = mergeToolActivity(
    { operation: 'edit', facts: [{ label: 'a', value: '1' }], content: [{ type: 'text', text: 'one' }] },
    {
      operation: 'other',
      facts: [
        { label: 'a', value: '2' },
        { label: 'b', value: '3' },
      ],
      content: [{ type: 'text', text: 'two' }],
    },
  );
  assert.equal(merged?.operation, 'edit', 'generic other never overrides a specific operation');
  assert.deepEqual(merged?.facts, [
    { label: 'a', value: '2' },
    { label: 'b', value: '3' },
  ]);
  assert.equal(merged?.content?.length, 2);
});

test('diff content counts added/removed lines from the supplied unified diff', () => {
  const mixed = [
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1,4 +1,5 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    ' export { a, b, c };',
  ].join('\n');
  const addedOnly = ['--- /dev/null', '+++ b/new.ts', '@@ -0,0 +1,2 @@', '+one', '+two'].join('\n');
  const removedOnly = ['--- a/old.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-one', '-two'].join('\n');
  const contextOnly = ['--- a/same.ts', '+++ b/same.ts', '@@ -1,2 +1,2 @@', ' one', ' two'].join('\n');
  const crlf = mixed.replace(/\n/g, '\r\n');

  const mixedContent = extractToolContent({ type: 'diff', path: '/workspace/src/app.ts', unified: mixed });
  assert.equal(mixedContent.length, 1);
  assert.equal(mixedContent[0]?.type, 'diff');
  if (mixedContent[0]?.type === 'diff') {
    assert.equal(mixedContent[0].change.unified, mixed);
    assert.equal(mixedContent[0].change.addedLines, 2);
    assert.equal(mixedContent[0].change.removedLines, 1);
  }

  const addedContent = extractToolContent({ type: 'diff', path: '/workspace/new.ts', diff: addedOnly });
  if (addedContent[0]?.type !== 'diff') assert.fail('expected a diff content entry');
  assert.equal(addedContent[0].change.addedLines, 2);
  assert.equal(addedContent[0].change.removedLines, 0);

  const removedContent = extractToolContent({
    type: 'diff',
    path: '/workspace/old.ts',
    unified: removedOnly,
  });
  if (removedContent[0]?.type !== 'diff') assert.fail('expected a diff content entry');
  assert.equal(removedContent[0].change.addedLines, 0);
  assert.equal(removedContent[0].change.removedLines, 2);

  const contextContent = extractToolContent({
    type: 'diff',
    path: '/workspace/same.ts',
    unified: contextOnly,
  });
  if (contextContent[0]?.type !== 'diff') assert.fail('expected a diff content entry');
  assert.equal(contextContent[0].change.addedLines, 0);
  assert.equal(contextContent[0].change.removedLines, 0);

  const crlfContent = extractToolContent({ type: 'diff', path: '/workspace/src/app.ts', unified: crlf });
  if (crlfContent[0]?.type !== 'diff') assert.fail('expected a diff content entry');
  assert.equal(crlfContent[0].change.addedLines, 2);
  assert.equal(crlfContent[0].change.removedLines, 1);

  // A marker-less diff snippet bypasses the early patch splitter and exercises
  // the `summarizeUnifiedDiff(unified)` branch directly.
  const snippet = '+added one\n+added two\n-removed one\n context';
  const snippetContent = extractToolContent({
    type: 'diff',
    path: '/workspace/src/app.ts',
    unified: snippet,
  });
  if (snippetContent[0]?.type !== 'diff') assert.fail('expected a diff content entry');
  assert.equal(snippetContent[0].change.unified, snippet);
  assert.equal(snippetContent[0].change.addedLines, 2);
  assert.equal(snippetContent[0].change.removedLines, 1);

  const normalized = normalizeToolEvent({
    type: 'tool.result',
    id: 'c3',
    status: 'ok',
    title: 'work/.env',
    result: { type: 'diff', path: '/workspace/src/app.ts', unified: snippet },
  });
  assert.equal(normalized.type, 'tool.result');
  if (normalized.type === 'tool.result') {
    const contentDiff = normalized.activity?.content?.find((item) => item.type === 'diff');
    assert.equal(contentDiff?.type, 'diff');
    if (contentDiff?.type === 'diff') {
      assert.equal(contentDiff.change.addedLines, 2);
      assert.equal(contentDiff.change.removedLines, 1);
    }
    assert.equal(normalized.activity?.changes?.length, 1);
    assert.equal(normalized.activity?.changes?.[0]?.path, '/workspace/src/app.ts');
    assert.equal(normalized.activity?.changes?.[0]?.addedLines, 2);
    assert.equal(normalized.activity?.changes?.[0]?.removedLines, 1);
  }
  assert.deepEqual(summarizeUnifiedDiff(mixed), { addedLines: 2, removedLines: 1 });
  assert.deepEqual(summarizeUnifiedDiff(addedOnly), { addedLines: 2, removedLines: 0 });
  assert.deepEqual(summarizeUnifiedDiff(removedOnly), { addedLines: 0, removedLines: 2 });
  assert.deepEqual(summarizeUnifiedDiff(contextOnly), { addedLines: 0, removedLines: 0 });
});

test('single-object diff result prefers unified diff when oldText and newText are empty', () => {
  const single = toolFileChangesFromResult({
    type: 'diff',
    path: '/workspace/a.ts',
    oldText: '',
    newText: '',
    unified: '+a\n-b',
  });
  assert.deepEqual(single, [
    { path: '/workspace/a.ts', change: 'edit', unified: '+a\n-b', addedLines: 1, removedLines: 1 },
  ]);

  const fromArray = toolFileChangesFromResult([
    { type: 'diff', path: '/workspace/a.ts', oldText: '', newText: '', unified: '+a\n-b' },
  ]);
  assert.deepEqual(fromArray, single);
});

test('default payload formats keep legacy patch/filediff shapes while specs can supply their own formats', () => {
  const applyPatch = [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '@@ -1,1 +1,2 @@',
    '-old',
    '+new',
    '*** Add File: src/b.ts',
    '+hello',
    '*** Delete File: src/old.ts',
    '*** End Patch',
  ].join('\n');
  const defaultChanges = toolFileChangesFromInput(applyPatch);
  assert.equal(defaultChanges.length, 3);
  assert.equal(defaultChanges[0]?.path, 'src/a.ts');
  assert.equal(defaultChanges[1]?.change, 'create');
  assert.equal(defaultChanges[2]?.change, 'delete');

  const spec: ToolNormalizerSpec = {
    classify: ({ name }) => (name === 'edit' ? { operation: 'edit' } : undefined),
    formats: [
      {
        name: 'custom',
        keys: {
          path: ['fileTarget'],
          oldText: ['prior'],
          newText: ['next'],
          writeContent: ['body'],
          diffText: ['patchText'],
        },
        subjectKeys: {
          command: ['shellCommand'],
          query: ['searchTerm'],
          path: ['fileTarget'],
        },
        parsePatchText: (text, fallbackPath) =>
          text.startsWith('CUSTOM ')
            ? [
                {
                  path: fallbackPath ?? 'custom.ts',
                  change: 'edit',
                  unified: text,
                  addedLines: 1,
                  removedLines: 1,
                },
              ]
            : [],
        extractInput: (input, ctx) => {
          if (typeof input !== 'object' || input === null) return [];
          const record = input as Record<string, unknown>;
          return typeof record['customChange'] === 'string'
            ? [
                {
                  path: ctx.pickString(record, ctx.keys.path) ?? 'custom.ts',
                  change: 'edit',
                  unified: record['customChange'],
                  addedLines: 1,
                  removedLines: 0,
                },
              ]
            : [];
        },
        extractResult: (result, ctx) =>
          typeof result === 'object' &&
          result !== null &&
          typeof (result as Record<string, unknown>)['resultDiff'] === 'string'
            ? [
                {
                  path: ctx.pickString(result as Record<string, unknown>, ctx.keys.path) ?? 'res.ts',
                  change: 'edit',
                  unified: (result as Record<string, unknown>)['resultDiff'] as string,
                  addedLines: 2,
                  removedLines: 0,
                },
              ]
            : [],
      },
    ],
  };

  const customCall = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'c',
      name: 'edit',
      input: { fileTarget: '/workspace/a.ts', customChange: 'CUSTOM', prior: 'a', next: 'b' },
    },
    spec,
  );
  assert.equal(customCall.type, 'tool.call');
  if (customCall.type === 'tool.call') {
    assert.equal(customCall.activity?.subject?.type, 'file');
    if (customCall.activity?.subject?.type === 'file') {
      assert.equal(customCall.activity.subject.path, '/workspace/a.ts');
    }
    assert.equal(customCall.activity?.changes?.[0]?.path, '/workspace/a.ts');
  }

  const customResult = normalizeToolEvent(
    {
      type: 'tool.result',
      id: 'c',
      status: 'ok',
      name: 'edit',
      result: { fileTarget: '/workspace/r.ts', resultDiff: 'CUSTOM' },
    },
    spec,
  );
  assert.equal(customResult.type, 'tool.result');
  if (customResult.type === 'tool.result') {
    assert.equal(customResult.activity?.changes?.[0]?.path, '/workspace/r.ts');
    assert.equal(customResult.activity?.changes?.[0]?.addedLines, 2);
  }

  const customPatch = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'p',
      name: 'edit',
      input: { fileTarget: '/workspace/p.ts', patchText: 'CUSTOM patch body' },
    },
    spec,
  );
  assert.equal(customPatch.type, 'tool.call');
  if (customPatch.type === 'tool.call') {
    assert.equal(customPatch.activity?.changes?.[0]?.path, '/workspace/p.ts');
  }

  // Custom formats are self-contained: legacy-only fields are not consulted.
  assert.deepEqual(
    toolFileChangesFromInput(
      { file_path: '/workspace/legacy.ts', old_string: 'a', new_string: 'b' },
      { formats: spec.formats ?? [] },
    ),
    [],
  );

  // Default filediff/structuredPatch shapes stay intact without explicit formats.
  const filediff = toolFileChangesFromResult({
    metadata: { filediff: { file: '/workspace/f.ts', before: 'a', after: 'b' } },
  });
  assert.equal(filediff.length, 1);
  assert.equal(filediff[0]?.path, '/workspace/f.ts');
  const structured = normalizeToolEvent({
    type: 'tool.result',
    id: 's',
    status: 'ok',
    name: 'edit',
    result: {
      path: '/workspace/s.ts',
      structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
    },
  });
  if (structured.type === 'tool.result') {
    assert.equal(structured.activity?.changes?.[0]?.path, '/workspace/s.ts');
    assert.equal(structured.activity?.changes?.[0]?.addedLines, 1);
    assert.equal(structured.activity?.changes?.[0]?.removedLines, 1);
  }
});

test('reconcileToolHistoryBlock repairs stale persisted activity while preserving media and changes', () => {
  const spec: ToolNormalizerSpec = {
    classify: ({ name }) => (name === 'mcp_wrapper' ? { operation: 'mcp' } : undefined),
    describeInput: (input) => {
      if (typeof input !== 'object' || input === null) return {};
      const rec = input as Record<string, unknown>;
      return {
        label: `${String(rec['server'])} / ${String(rec['tool'])}`,
        input: rec['args'],
        facts: [
          { label: 'Server', value: String(rec['server']), mono: true },
          { label: 'Tool', value: String(rec['tool']), mono: true },
        ],
      };
    },
  };
  const repaired = reconcileToolHistoryBlock(
    {
      type: 'tool_call',
      id: 'tc_stale',
      name: 'mcp_wrapper',
      kind: 'execute',
      status: 'ok',
      input: { server: 'svc', tool: 'spawn', args: { role: 'worker' } },
      output: 'done',
      activity: {
        operation: 'shell',
        nativeName: 'mcp_wrapper',
        changes: [{ path: '/workspace/out.ts', change: 'edit', addedLines: 1, removedLines: 0 }],
        content: [{ type: 'media', mediaId: 'm1', mediaType: 'image/png' }],
      },
    },
    spec,
  );
  assert.equal(repaired.operation, 'mcp');
  assert.equal(repaired.label, 'svc / spawn');
  assert.deepEqual(repaired.input, { role: 'worker' });
  assert.deepEqual(repaired.facts, [
    { label: 'Server', value: 'svc', mono: true },
    { label: 'Tool', value: 'spawn', mono: true },
  ]);
  assert.equal(repaired.changes?.length, 1);
  assert.ok(repaired.content?.some((item) => item.type === 'media' && item.mediaId === 'm1'));
  assert.ok(repaired.content?.some((item) => item.type === 'text' && item.text === 'done'));

  // Empty unwrapped args do not revert to the outer wrapper envelope.
  const emptyArgs = reconcileToolHistoryBlock(
    {
      type: 'tool_call',
      id: 'tc_empty',
      name: 'mcp_wrapper',
      status: 'ok',
      input: { server: 'svc', tool: 'status', args: {} },
      activity: { operation: 'shell', nativeName: 'mcp_wrapper' },
    },
    spec,
  );
  assert.equal(emptyArgs.operation, 'mcp');
  assert.equal(emptyArgs.input, undefined);

  // Shared declarative block helpers.
  const checklist = checklistFromItems(
    [
      { title: 'Step 1', status: 'completed' },
      { content: 'Step 2', status: 'in_progress', activeForm: 'Working' },
    ],
    'Steps',
  );
  assert.deepEqual(checklist.subject, { type: 'text', text: '1/2 done' });
  assert.equal(checklist.content?.[0]?.type, 'checklist');

  const code = codeBlockFromInput({ code: 'const x = 1;' }, 'code', 'Code', 'typescript');
  assert.deepEqual(code.content, [
    { type: 'code', label: 'Code', code: 'const x = 1;', language: 'typescript' },
  ]);
});
