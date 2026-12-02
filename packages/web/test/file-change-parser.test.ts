import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeLineDiff,
  extractFileChangesFromToolCall,
  isEditOrWriteTool,
  parseUnifiedDiff,
} from '../src/client/transcript/file-change-parser.ts';

test('extractFileChangesFromToolCall handles Claude Edit, MultiEdit, and Write', () => {
  const edit = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'cl_1',
    name: 'Edit',
    status: 'ok',
    input: {
      file_path: '/repo/src/index.ts',
      old_string: 'const a = 1;\nconst b = 2;',
      new_string: 'const a = 1;\nconst b = 3;\nconst c = 4;',
    },
  });
  assert.equal(edit.length, 1);
  assert.equal(edit[0]?.mode, 'edit');
  assert.equal(edit[0]?.path, '/repo/src/index.ts');
  assert.equal(edit[0]?.language, 'ts');
  assert.equal(edit[0]?.addedLines, 2);
  assert.equal(edit[0]?.removedLines, 1);

  const multi = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'cl_2',
    name: 'MultiEdit',
    status: 'ok',
    input: {
      file_path: '/repo/src/app.tsx',
      edits: [
        { old_string: 'let x = 1;', new_string: 'const x = 1;' },
        { old_string: 'return x;', new_string: 'return x + 1;\n// done' },
      ],
    },
  });
  assert.equal(multi.length, 1);
  assert.equal(multi[0]?.language, 'tsx');
  assert.equal(multi[0]?.addedLines, 3);
  assert.equal(multi[0]?.removedLines, 2);

  const write = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'cl_3',
    name: 'Write',
    status: 'ok',
    input: {
      file_path: '/repo/README.md',
      content: '# Title\n\nBody line\n',
    },
  });
  assert.equal(write.length, 1);
  assert.equal(write[0]?.mode, 'write');
  assert.equal(write[0]?.language, 'md');
  assert.equal(write[0]?.addedLines, 3);
  assert.equal(write[0]?.removedLines, 0);
});

test('extractFileChangesFromToolCall handles Pi, Agy, Codex apply_patch, and OpenCode ACP formats', () => {
  const piEdit = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'pi_1',
    name: 'edit',
    kind: 'edit',
    status: 'ok',
    input: { path: 'src/util.py', oldText: 'return False', newText: 'return True' },
  });
  assert.equal(piEdit[0]?.path, 'src/util.py');
  assert.equal(piEdit[0]?.language, 'py');
  assert.equal(piEdit[0]?.addedLines, 1);
  assert.equal(piEdit[0]?.removedLines, 1);

  const agyEdit = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_1',
    name: 'replace_file_content',
    status: 'ok',
    input: {
      TargetFile: '/repo/styles.css',
      ReplacementChunks: [
        { StartLine: 10, EndLine: 12, TargetContent: 'color: red;', ReplacementContent: 'color: blue;' },
      ],
    },
  });
  assert.equal(agyEdit[0]?.language, 'css');
  assert.equal(agyEdit[0]?.addedLines, 1);
  assert.equal(agyEdit[0]?.removedLines, 1);
  assert.ok(agyEdit[0]?.diffLines?.some((l) => l.kind === 'hunk' && l.text.includes('10-12')));

  const agyWrite = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_2',
    name: 'write_to_file',
    status: 'ok',
    input: { TargetFile: '/repo/main.rs', CodeContent: 'fn main() {\n    println!("hi");\n}\n' },
  });
  assert.equal(agyWrite[0]?.mode, 'write');
  assert.equal(agyWrite[0]?.language, 'rs');
  assert.equal(agyWrite[0]?.addedLines, 3);

  const codexPatch = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'cdx_1',
    name: 'apply_patch',
    kind: 'edit',
    status: 'ok',
    input: {
      patch: [
        '*** Begin Patch',
        '*** Update File: src/server.ts',
        '@@',
        '-const port = 3000;',
        '+const port = 4000;',
        '*** Add File: src/new.ts',
        '+export const ready = true;',
        '*** End Patch',
      ].join('\n'),
    },
  });
  assert.equal(codexPatch.length, 2);
  assert.equal(codexPatch[0]?.path, 'src/server.ts');
  assert.equal(codexPatch[0]?.addedLines, 1);
  assert.equal(codexPatch[0]?.removedLines, 1);
  assert.equal(codexPatch[1]?.mode, 'write');
  assert.equal(codexPatch[1]?.path, 'src/new.ts');

  const acpContent = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'oc_1',
    name: 'edit',
    status: 'ok',
    result: {
      content: [
        {
          type: 'diff',
          path: 'src/config.json',
          oldText: '{"debug": false}',
          newText: '{"debug": true}',
        },
      ],
    },
  });
  assert.equal(acpContent.length, 1);
  assert.equal(acpContent[0]?.language, 'json');
  assert.equal(acpContent[0]?.addedLines, 1);
  assert.equal(acpContent[0]?.removedLines, 1);
});

test('parseUnifiedDiff tracks line numbers and computeLineDiff preserves unchanged context', () => {
  const diff = parseUnifiedDiff('@@ -10,2 +10,3 @@\n context\n-old line\n+new line\n+extra line');
  assert.equal(diff[0]?.kind, 'hunk');
  assert.deepEqual(
    diff.slice(1).map((d) => [d.kind, d.oldLine, d.newLine]),
    [
      ['context', 10, 10],
      ['remove', 11, undefined],
      ['add', undefined, 11],
      ['add', undefined, 12],
    ],
  );

  const computed = computeLineDiff('a\nb\nc', 'a\nx\nc', 5);
  assert.deepEqual(
    computed.map((d) => [d.kind, d.text, d.oldLine, d.newLine]),
    [
      ['context', 'a', 5, 5],
      ['remove', 'b', 6, undefined],
      ['add', 'x', undefined, 6],
      ['context', 'c', 7, 7],
    ],
  );
});

test('extractFileChangesFromToolCall unwraps stringified JSON inputs, metadata.filediff, and structuredPatch', () => {
  const jsonStringInput = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'str_1',
    name: 'edit',
    status: 'ok',
    input: JSON.stringify({
      file_path: 'src/app.ts',
      old_string: 'const v = 1;',
      new_string: 'const v = 2;',
    }),
  });
  assert.equal(jsonStringInput.length, 1);
  assert.equal(jsonStringInput[0]?.mode, 'edit');
  assert.equal(jsonStringInput[0]?.addedLines, 1);
  assert.equal(jsonStringInput[0]?.removedLines, 1);

  const filediffResult = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'oc_meta',
    name: 'edit',
    status: 'ok',
    result: {
      metadata: {
        filediff: {
          file: 'src/theme.css',
          before: 'color: #000;',
          after: 'color: #111;',
        },
      },
    },
  });
  assert.equal(filediffResult.length, 1);
  assert.equal(filediffResult[0]?.path, 'src/theme.css');
  assert.equal(filediffResult[0]?.language, 'css');

  const claudeStructured = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'cl_sp',
    name: 'Edit',
    status: 'ok',
    result: {
      filePath: 'src/lib.ts',
      structuredPatch: [
        {
          oldStart: 10,
          oldLines: 2,
          newStart: 10,
          newLines: 2,
          lines: [' const ok = true;', '-const count = 1;', '+const count = 2;'],
        },
      ],
    },
  });
  assert.equal(claudeStructured.length, 1);
  assert.equal(claudeStructured[0]?.path, 'src/lib.ts');
  assert.equal(claudeStructured[0]?.addedLines, 1);
  assert.equal(claudeStructured[0]?.removedLines, 1);
});

test('extractFileChangesFromToolCall normalizes agy edit_file, write_file, and truncated ACP JSON inputs', () => {
  const agyEditFile = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_ef_1',
    name: 'edit_file',
    title: 'File packages/web/src/client/thread/composer.tsx',
    status: 'failed',
    input: {
      Path: '/repo/packages/web/src/client/thread/composer.tsx',
      Target: '  <div className="px-4 pt-3.5 pb-2">',
      Replacement: '  <div className="px-4 pt-3 pb-1">',
    },
    result: 'target content not found',
  });
  assert.equal(agyEditFile.length, 1);
  assert.equal(agyEditFile[0]?.mode, 'edit');
  assert.equal(agyEditFile[0]?.path, '/repo/packages/web/src/client/thread/composer.tsx');
  assert.equal(agyEditFile[0]?.language, 'tsx');
  assert.equal(agyEditFile[0]?.addedLines, 1);
  assert.equal(agyEditFile[0]?.removedLines, 1);

  const agyWriteFile = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_wf_1',
    name: 'write_file',
    title: 'File src/new.ts',
    status: 'ok',
    input: {
      Path: '/repo/src/new.ts',
      Content: 'export const ok = true;\nexport const count = 2;\n',
      Overwrite: true,
    },
  });
  assert.equal(agyWriteFile.length, 1);
  assert.equal(agyWriteFile[0]?.mode, 'write');
  assert.equal(agyWriteFile[0]?.path, '/repo/src/new.ts');
  assert.equal(agyWriteFile[0]?.language, 'ts');
  assert.equal(agyWriteFile[0]?.addedLines, 2);

  // Front-truncated ACP rawInput JSON (head + "Replacement": key clipped off before ", \"Target\": ...").
  const frontClipped = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_clip_1',
    name: 'edit_file',
    title: 'File packages/web/src/client/thread/composer.tsx',
    status: 'ok',
    input:
      '  <span>Commands</span>\\n  <span>Tab · Enter</span>\\n</div>",\n  "Target": "  <span>Commands</span>\\n  <span>Old hint</span>\\n</div>"\n}',
    result: {},
  });
  assert.equal(frontClipped.length, 1);
  assert.equal(frontClipped[0]?.mode, 'edit');
  assert.equal(frontClipped[0]?.path, 'packages/web/src/client/thread/composer.tsx');
  assert.equal(frontClipped[0]?.language, 'tsx');
  assert.equal(frontClipped[0]?.addedLines, 1);
  assert.equal(frontClipped[0]?.removedLines, 1);

  // Tail-truncated ACP rawInput JSON missing closing quote & brace.
  const tailClipped = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_clip_2',
    name: 'edit_file',
    status: 'ok',
    input: '{"Path": "src/util.ts", "Target": "const a = 1;", "Replacement": "const a = 2;',
  });
  assert.equal(tailClipped.length, 1);
  assert.equal(tailClipped[0]?.path, 'src/util.ts');
  assert.equal(tailClipped[0]?.addedLines, 1);
  assert.equal(tailClipped[0]?.removedLines, 1);
});

test('extractFileChangesFromToolCall never misclassifies read_file or command output as edits', () => {
  // Reproduces reading a source file that contains diff syntax literals and partial JSON snippets.
  const readFileCall = {
    type: 'tool_call' as const,
    id: 'agy_read_1',
    name: 'read_file',
    kind: 'read' as const,
    title: 'File packages/web/test/file-change-parser.test.ts',
    status: 'ok' as const,
    input: { Path: '/repo/packages/web/test/file-change-parser.test.ts', StartLine: 265, EndLine: 305 },
    result:
      '301:     input: \'{"Path": "src/util.ts", "Target": "const a = 1;", "Replacement": "const a = 2;\',\n302:   });\n303: if (text.includes(\'*** Begin Patch\')) return [];',
  };
  assert.equal(isEditOrWriteTool(readFileCall), false);
  assert.deepEqual(extractFileChangesFromToolCall(readFileCall), []);

  // Even without `kind`, explicit read_file / grep / run_command tools stay non-file-change.
  const readNoKind = {
    type: 'tool_call' as const,
    id: 'agy_read_2',
    name: 'read_file',
    title: 'File packages/web/src/client/transcript/file-change-parser.ts',
    status: 'ok' as const,
    input: { Path: '/repo/packages/web/src/client/transcript/file-change-parser.ts' },
    output:
      "645:     (pickRawString(rec, OLD_TEXT_KEYS) !== undefined)\n828: if (patch.includes('*** Begin Patch')) {}",
  };
  assert.equal(isEditOrWriteTool(readNoKind), false);
  assert.deepEqual(extractFileChangesFromToolCall(readNoKind), []);

  // Half-truncated edit input missing Replacement must not render a fake 100%-deletion diff (`- ...`).
  const halfTruncatedEdit = extractFileChangesFromToolCall({
    type: 'tool_call',
    id: 'agy_half_1',
    name: 'edit_file',
    status: 'ok',
    input: '{"Path": "src/a.ts", "Target": "...',
  });
  assert.deepEqual(halfTruncatedEdit, []);
});
