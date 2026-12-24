/**
 * DIRECT — exercises the pure transcript logic modules
 * `packages/web/src/client/transcript/{data,status,tool-catalog,tool-call-summary}.ts`,
 * `packages/web/src/client/transcript/change-extractors/{partial-json,diff-lines,extractors,types}.ts`,
 * `packages/web/src/client/transcript/file-change-parser.ts` and
 * `packages/web/src/client/transcript/markdown-cache.ts`.
 *
 * State: `lastCase` selects one of 25 transcript scenarios; `caseHolds` records
 * the evaluated result. `cacheFilled`/`cacheHolds` run a bounded 80-entry
 * markdown cache fill to check the 64-entry / 1,000,000-char LRU bound.
 * Actions: `checkTranscriptCase`, `fillMarkdownCache`.
 * Bounds: literal tool calls/patches/diffs/JSON payloads, fixed model/profile
 * fixtures, all five tool-call and four lifecycle statuses, 80 unique markdown
 * texts for the cache bound.
 * Properties: `transcriptCasesHold` — unknown data never throws and renders as
 * text; previews collapse whitespace and clip with ellipsis; status labels /
 * variants / tones are exhaustive and total usage numbers format per boundary;
 * tool catalog normalizes path prefixes, prefers explicit kinds, resolves
 * descriptor kinds / token rules, labels mcp/slash tools, and exposes
 * kind-appropriate preview keys/title policies; tool summaries pick input
 * previews, resolve titles/prefixes/bare paths/command fallbacks and file
 * counts, extract readable result wrappers/exit codes/content lists, detect
 * duplicate output, and reject non-objects; partial JSON recovery decodes
 * strings/escapes/unicode/numbers/bools, recovers leading fragments into the
 * paired old/new field, strips wrapper nesting and merges outer fields; diff
 * helpers split CRLF/trailing newlines, summarize additions/removals, compute
 * line diffs, parse unified diffs, apply-patches (update/add/delete/move),
 * multi-file diffs with path discovery, and recognize payload locations;
 * every built-in change extractor produces the expected entry mode/path/lines
 * and the pipeline falls back to linked diff blocks; markdown incremental lex
 * is equivalent to full lex for extensions/link-ref tails, returns retained
 * token identity from the cache, and the cache never exceeds 64 entries.
 * Exclusions: React block components, markdown/code-highlight rendering,
 * change-extractor plugin registry side effects (ensureDefaultChangeExtractors
 * is not invoked), real filesystem/git I/O, syntax highlighter engines.
 */
import type { Block, Message } from '@dirijen/web-sdk';
import {
  computeLineDiff,
  findDiffStringInPayload,
  looksLikeApplyPatch,
  looksLikeUnifiedDiff,
  makeEditEntry,
  makeWriteEntry,
  parseApplyPatch,
  parseUnifiedDiff,
  splitLines,
  splitMultiFileUnifiedDiff,
  summarizeDiffLines,
} from '../src/client/transcript/change-extractors/diff-lines.ts';
import {
  cleanPathFromTitle,
  defaultChangeExtractors,
} from '../src/client/transcript/change-extractors/extractors.ts';
import {
  asRecord,
  pickRawString,
  pickString,
  recoverPartialJsonRecord,
} from '../src/client/transcript/change-extractors/partial-json.ts';
import { inlinePreview, stringifyUnknown } from '../src/client/transcript/data.ts';
import {
  extractFileChangesFromToolCall,
  fileChangesFromDiffBlocks,
} from '../src/client/transcript/file-change-parser.ts';
import {
  incrementalLex,
  lexMarkdownIncremental,
  MARKDOWN_LEX_CACHE_MAX_ENTRIES,
  markdownLexCacheEntries,
} from '../src/client/transcript/markdown-cache.ts';
import { lifecycleStatus, toolStatus, usageNumber } from '../src/client/transcript/status.ts';
import {
  extractReadableResult,
  isDuplicateOutputAndResult,
  isEmptyPlainObject,
  resolveToolSummary,
  summarizeToolInput,
} from '../src/client/transcript/tool-call-summary.ts';
import {
  EDIT_TOOL_NAMES,
  formatToolAction,
  NON_FILE_CHANGE_TOOL_NAMES,
  normalizeToolName,
  normalizeToolNameString,
  previewKeysFor,
  resolvedKind,
  titlePolicyFor,
} from '../src/client/transcript/tool-catalog.ts';

type CaseId =
  | 'data_stringify'
  | 'data_preview'
  | 'status_mappings'
  | 'usage_numbers'
  | 'tool_names'
  | 'tool_kinds'
  | 'tool_labels_and_preview'
  | 'tool_summary_input'
  | 'tool_summary_resolve'
  | 'extract_readable_result'
  | 'duplicate_and_empty'
  | 'partial_json_record'
  | 'partial_json_wrappers'
  | 'diff_lines_basic'
  | 'diff_unified_and_patch'
  | 'diff_multi_file'
  | 'diff_payload_detection'
  | 'extractor_acp_diff'
  | 'extractor_multi_chunk'
  | 'extractor_input_pair'
  | 'extractor_result_shapes'
  | 'extractor_patch_and_write'
  | 'parser_diff_blocks'
  | 'parser_tool_call_pipeline'
  | 'extractor_flags_and_path'
  | 'markdown_incremental'
  | 'markdown_cache_hit';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;
let cacheFilled = false;
let cacheHolds = true;

const tc = (input: Record<string, unknown>): Extract<Block, { type: 'tool_call' }> =>
  ({ type: 'tool_call', id: 'tool1', name: 'tool', status: 'ok', ...input }) as never;

const extractor = (id: string) => {
  const found = defaultChangeExtractors.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`missing extractor ${id}`);
  return found;
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'data_stringify') {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    return (
      stringifyUnknown(undefined) === '' &&
      stringifyUnknown('plain') === 'plain' &&
      stringifyUnknown({ a: 1 }) === '{\n  "a": 1\n}' &&
      stringifyUnknown(3) === '3' &&
      stringifyUnknown(null) === 'null' &&
      stringifyUnknown(10n) === '10' &&
      stringifyUnknown(cyclic) === '[object Object]'
    );
  }
  if (id === 'data_preview') {
    return (
      inlinePreview('  a\n\n b  ') === 'a b' &&
      inlinePreview('abcdef', 5) === 'abcd…' &&
      inlinePreview('abcdef', 6) === 'abcdef' &&
      inlinePreview('', 4) === '' &&
      inlinePreview(undefined) === ''
    );
  }
  if (id === 'status_mappings') {
    const toolExpected: ReadonlyArray<[Parameters<typeof toolStatus>[0], string, string, string]> = [
      ['pending', 'pending', 'outline', 'pending'],
      ['in_progress', 'running', 'info-subtle', 'info'],
      ['ok', 'done', 'success-subtle', 'success'],
      ['failed', 'failed', 'destructive-subtle', 'danger'],
      ['declined', 'declined', 'warning-subtle', 'warning'],
    ];
    for (const [status, label, variant, tone] of toolExpected) {
      const value = toolStatus(status);
      if (value.label !== label || value.variant !== variant || value.tone !== tone) return false;
    }
    const lifecycleExpected: ReadonlyArray<[Parameters<typeof lifecycleStatus>[0], string, string, string]> =
      [
        ['running', 'running', 'info-subtle', 'info'],
        ['ok', 'done', 'success-subtle', 'success'],
        ['failed', 'failed', 'destructive-subtle', 'danger'],
        ['cancelled', 'cancelled', 'warning-subtle', 'warning'],
      ];
    for (const [status, label, variant, tone] of lifecycleExpected) {
      const value = lifecycleStatus(status);
      if (value.label !== label || value.variant !== variant || value.tone !== tone) return false;
    }
    return (
      toolStatus('declined').label !== lifecycleStatus('cancelled').label &&
      toolStatus('ok').tone === lifecycleStatus('ok').tone
    );
  }
  if (id === 'usage_numbers') {
    return (
      usageNumber(0) === '0' &&
      usageNumber(999) === '999' &&
      usageNumber(1000) === '1.0k' &&
      usageNumber(5000) === '5.0k' &&
      usageNumber(10000) === '10k' &&
      usageNumber(125000) === '125k' &&
      usageNumber(999999) === '1000k' &&
      usageNumber(1000000) === '1.0M' &&
      usageNumber(1500000) === '1.5M'
    );
  }
  if (id === 'tool_names') {
    return (
      normalizeToolNameString('Bash') === 'bash' &&
      normalizeToolNameString('mcp/server/tool.name') === 'name' &&
      normalizeToolName({ name: 'Server:Read' }) === 'read' &&
      normalizeToolNameString('no-separators') === 'no-separators' &&
      formatToolAction('read_file') === 'Read' &&
      formatToolAction('  view_outline ') === 'Outline' &&
      formatToolAction('') === 'Tool' &&
      formatToolAction('   ') === 'Tool' &&
      formatToolAction('mcp__server__read__file') === 'server / read_file' &&
      formatToolAction('mcp:server:tool') === 'server / tool' &&
      formatToolAction('server/tool') === 'server / tool' &&
      formatToolAction('/absolute/path') === '/absolute/path' &&
      formatToolAction('unknown_x') === 'unknown_x' &&
      formatToolAction('bash') === 'Shell'
    );
  }
  if (id === 'tool_kinds') {
    return (
      resolvedKind('edit', 'bash') === 'edit' &&
      resolvedKind(undefined, 'read_file') === 'read' &&
      resolvedKind(undefined, 'edit_file') === 'edit' &&
      resolvedKind(undefined, 'bash') === 'execute' &&
      resolvedKind(undefined, 'grep') === 'search' &&
      resolvedKind(undefined, 'web_fetch') === 'fetch' &&
      resolvedKind(undefined, 'delete_file') === 'delete' &&
      resolvedKind(undefined, 'move_file') === 'move' &&
      resolvedKind(undefined, 'todowrite') === 'think' &&
      resolvedKind(undefined, 'mcp__server__custom') === 'other' &&
      resolvedKind(undefined, 'my_delete_tool') === 'delete' &&
      resolvedKind(undefined, 'weird_rename_thing') === 'move' &&
      resolvedKind(undefined, 'unmatched_tool') === 'other' &&
      resolvedKind(undefined, 'foo_todo_bar') === 'think' &&
      resolvedKind(undefined, 'custom_bash_tool') === 'execute' &&
      resolvedKind(undefined, 'x', [{ kind: 'read', exact: ['x'] }]) === 'read' &&
      resolvedKind(undefined, 'x', [{ kind: 'search', includes: ['x'] }]) === 'search' &&
      resolvedKind(undefined, 'x', []) === 'other' &&
      resolvedKind(undefined, 'bash', [{ kind: 'read', exact: ['bash'] }]) === 'read'
    );
  }
  if (id === 'tool_labels_and_preview') {
    return (
      previewKeysFor('execute', 'bash')[0] === 'CommandLine' &&
      previewKeysFor('search', 'grep')[0] === 'Query' &&
      previewKeysFor('fetch', 'web_fetch')[0] === 'Url' &&
      previewKeysFor('read', 'read_file')[0] === 'AbsolutePath' &&
      previewKeysFor('other', 'x')[0] === 'AbsolutePath' &&
      titlePolicyFor('read') === 'file' &&
      titlePolicyFor('edit') === 'file' &&
      titlePolicyFor('delete') === 'file' &&
      titlePolicyFor('move') === 'file' &&
      titlePolicyFor('execute') === 'command' &&
      titlePolicyFor('search') === undefined &&
      EDIT_TOOL_NAMES.has('edit') &&
      EDIT_TOOL_NAMES.has('write_file') &&
      EDIT_TOOL_NAMES.has('apply_patch') &&
      !EDIT_TOOL_NAMES.has('read_file') &&
      NON_FILE_CHANGE_TOOL_NAMES.has('read_file') &&
      NON_FILE_CHANGE_TOOL_NAMES.has('bash') &&
      !NON_FILE_CHANGE_TOOL_NAMES.has('edit_file')
    );
  }
  if (id === 'tool_summary_input') {
    const long = 'x'.repeat(120);
    return (
      summarizeToolInput(undefined) === null &&
      summarizeToolInput(null) === null &&
      summarizeToolInput('hello   world') === 'hello world' &&
      summarizeToolInput('   ') === null &&
      summarizeToolInput({ command: 'ls -la' }, 'execute', 'bash') === 'ls -la' &&
      summarizeToolInput({ cmd: ['a', 'b'] }, 'execute', 'bash') === 'a b' &&
      summarizeToolInput({ file_path: '/a/b/c.ts' }, 'read', 'read_file') === '/a/b/c.ts' &&
      summarizeToolInput({ file_path: '/a/b/c.ts', command: 'ls' }, 'read', 'read_file') === '/a/b/c.ts' &&
      summarizeToolInput({ questions: [{ question: 'Pick one?' }] }, undefined, 'ask_question') ===
        'Pick one?' &&
      summarizeToolInput({ questions: [{ question: '   ' }] }, undefined, 'ask_question') === null &&
      summarizeToolInput([1, 2]) === null &&
      summarizeToolInput(long, 'execute', 'bash') === `${'x'.repeat(89)}…` &&
      summarizeToolInput({ command: long }, 'execute', 'bash') === `${'x'.repeat(89)}…`
    );
  }
  if (id === 'tool_summary_resolve') {
    const ok = (
      actual: { action: string; target: string | undefined },
      action: string,
      target: string | undefined,
    ) => actual.action === action && actual.target === target;
    return (
      ok(
        resolveToolSummary(tc({ name: 'bash', input: { command: 'ls' }, title: '  ' }), undefined),
        'Shell',
        'ls',
      ) &&
      ok(
        resolveToolSummary(tc({ name: 'bash', input: { command: 'ls' }, title: 'bash' }), undefined),
        'Shell',
        'ls',
      ) &&
      ok(
        resolveToolSummary(tc({ name: 'bash', input: { command: 'ls' }, title: 'run bash' }), undefined),
        'Shell',
        'ls',
      ) &&
      ok(
        resolveToolSummary(tc({ name: 'bash', input: { command: 'ls' }, title: 'bash: echo hi' }), undefined),
        'Shell',
        'echo hi',
      ) &&
      ok(
        resolveToolSummary(
          tc({ name: 'bash', input: { command: 'ls' }, title: 'Shell: echo hi' }),
          undefined,
        ),
        'Shell',
        'echo hi',
      ) &&
      ok(
        resolveToolSummary(
          tc({ name: 'read_file', input: { file_path: '/a/b/c.ts' }, title: 'File /x.ts' }),
          '/a/b/c.ts',
        ),
        'Read',
        '/a/b/c.ts',
      ) &&
      ok(
        resolveToolSummary(
          tc({ name: 'read_file', input: { file_path: '/a/b/c.ts' }, title: '/a/b/c.ts' }),
          '/a/b/c.ts',
        ),
        'Read',
        '/a/b/c.ts',
      ) &&
      ok(
        resolveToolSummary(tc({ name: 'bash', input: { command: 'ls' }, title: 'Doing thing' }), undefined),
        'Doing thing',
        'ls',
      ) &&
      ok(
        resolveToolSummary(
          tc({
            name: 'edit_file',
            input: { file_path: '/a/b/c.ts' },
            title: 'edit_file',
            locations: [{ path: '/a/b/c.ts' }, { path: '/a/b/d.ts' }],
          }),
          '/a/b/c.ts',
        ),
        'Edit',
        '/a/b/c.ts (+1 file)',
      ) &&
      ok(
        resolveToolSummary(
          tc({ name: 'bash', input: { command: 'npm test' }, title: 'npm test' }),
          undefined,
        ),
        'Shell',
        'npm test',
      )
    );
  }
  if (id === 'extract_readable_result') {
    const mixed = extractReadableResult([{ type: 'text', text: 'a' }, { type: 'image' }]);
    return (
      extractReadableResult(undefined) === undefined &&
      extractReadableResult('plain') === 'plain' &&
      extractReadableResult([
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' },
      ]) === 'a\nb' &&
      extractReadableResult([{ type: 'content', content: { type: 'text', text: 'inner' } }]) === 'inner' &&
      Array.isArray(mixed) &&
      extractReadableResult({ output: '', exitCode: 2 }) === 'Exit code: 2' &&
      extractReadableResult({ output: 'hi', exitCode: 0 }) === 'hi' &&
      extractReadableResult({ output: 'hi', exitCode: 2 }) === 'hi\n[exit code 2]' &&
      extractReadableResult({ output: 'code 2', exitCode: 2 }) === 'code 2' &&
      extractReadableResult({ stdout: 'out', metadata: { exitCode: 4 } }) === 'out\n[exit code 4]' &&
      extractReadableResult({ error: 'boom', exit_code: 1 }) === 'boom\n[exit code 1]' &&
      extractReadableResult({
        content: [{ type: 'text', text: 'inner' }],
        exitCode: 5,
      }) === 'inner\n[exit code 5]' &&
      JSON.stringify(extractReadableResult({ foo: 'bar' })) === JSON.stringify({ foo: 'bar' })
    );
  }
  if (id === 'duplicate_and_empty') {
    return (
      isEmptyPlainObject({}) &&
      !isEmptyPlainObject({ a: 1 }) &&
      !isEmptyPlainObject([]) &&
      !isEmptyPlainObject(null) &&
      !isEmptyPlainObject('x') &&
      isDuplicateOutputAndResult('same', ' same ') &&
      isDuplicateOutputAndResult('prefix contains result', 'result') &&
      !isDuplicateOutputAndResult('out', 'missing') &&
      !isDuplicateOutputAndResult(' ', ' ') &&
      !isDuplicateOutputAndResult('out', { text: 'out' })
    );
  }
  if (id === 'partial_json_record') {
    const recovered = recoverPartialJsonRecord('{"a":"b\\n","n":3,"flag":true,"no":false} tail');
    const partialTail = recoverPartialJsonRecord('{"a":"unterminated');
    const escaped = recoverPartialJsonRecord('{"u":"\\u0041\\uZZZZ\\q"}');
    const lead = recoverPartialJsonRecord('old", "Target": "new"');
    const leadReverse = recoverPartialJsonRecord('new", "Replacement": "old"');
    const leadOldNew = recoverPartialJsonRecord('old", "new_string": "new"');
    const none = recoverPartialJsonRecord('no fields');
    return (
      recovered !== undefined &&
      recovered['a'] === 'b\n' &&
      recovered['n'] === 3 &&
      recovered['flag'] === true &&
      recovered['no'] === false &&
      partialTail !== undefined &&
      partialTail['a'] === 'unterminated' &&
      escaped !== undefined &&
      escaped['u'] === 'A\\uZZZZq' &&
      lead !== undefined &&
      lead['Target'] === 'new' &&
      lead['Replacement'] === 'old' &&
      leadReverse !== undefined &&
      leadReverse['Replacement'] === 'old' &&
      leadReverse['Target'] === 'new' &&
      leadOldNew !== undefined &&
      leadOldNew['new_string'] === 'new' &&
      leadOldNew['old_string'] === 'old' &&
      none === undefined
    );
  }
  if (id === 'partial_json_wrappers') {
    const wrapped = asRecord({
      rawInput: JSON.stringify({ a: 1, b: 'inner' }),
      b: 'outer',
      c: true,
    });
    const nested = asRecord({ args: { payload: { d: 4 } } });
    const array = asRecord([1, 2]);
    const invalid = asRecord('{bad', 0, true);
    const invalidOff = asRecord('{bad');
    const recovered = asRecord('{"a":"unterminated', 0, true);
    return (
      wrapped !== undefined &&
      wrapped['a'] === 1 &&
      wrapped['b'] === 'outer' &&
      wrapped['c'] === true &&
      nested !== undefined &&
      nested['d'] === 4 &&
      array === undefined &&
      invalidOff === undefined &&
      recovered !== undefined &&
      recovered['a'] === 'unterminated' &&
      pickString({ a: '' }, ['a']) === undefined &&
      pickString({ a: 0, a2: 'yes' }, ['a', 'a2']) === 'yes' &&
      pickString({ a: 'yes' }, ['missing', 'a']) === 'yes' &&
      pickRawString({ a: '' }, ['a']) === '' &&
      pickRawString({ a: 1, b: 'no' }, ['a', 'b']) === 'no' &&
      pickRawString(undefined, ['a']) === undefined &&
      invalid === undefined
    );
  }
  if (id === 'diff_lines_basic') {
    const edit = makeEditEntry('src/a.ts', [
      { kind: 'context', text: 'a' },
      { kind: 'add', text: 'b' },
      { kind: 'remove', text: 'c' },
      { kind: 'add', text: 'd' },
    ]);
    const write = makeWriteEntry('b.ts', 'one\ntwo\n');
    const emptyWrite = makeWriteEntry('c.ts', '');
    const lines = computeLineDiff('a\nb', 'a\nc');
    return (
      splitLines('a\r\nb\n')[0] === 'a' &&
      splitLines('a\r\nb\n')[1] === 'b' &&
      splitLines('a\r\nb\n').length === 2 &&
      splitLines('').length === 0 &&
      splitLines('one\n').join('|') === 'one' &&
      summarizeDiffLines(edit.diffLines ?? []).addedLines === 2 &&
      summarizeDiffLines(edit.diffLines ?? []).removedLines === 1 &&
      edit.mode === 'edit' &&
      edit.language === 'ts' &&
      edit.addedLines === 2 &&
      edit.removedLines === 1 &&
      write.mode === 'write' &&
      write.content === 'one\ntwo\n' &&
      write.addedLines === 2 &&
      write.removedLines === 0 &&
      emptyWrite.addedLines === 0 &&
      lines.length === 3 &&
      lines[0]?.kind === 'context' &&
      lines[1]?.kind === 'remove' &&
      lines[1]?.oldLine === 2 &&
      lines[2]?.kind === 'add' &&
      lines[2]?.newLine === 2
    );
  }
  if (id === 'diff_unified_and_patch') {
    const parsed = parseUnifiedDiff('@@ -1,2 +1,2 @@\n a\n-b\n+c');
    const patch = parseApplyPatch(
      '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: b.ts\n+hello\n*** Delete File: c.ts\n*** Move to: d.ts\n*** End Patch',
    );
    return (
      parsed.length === 4 &&
      parsed[0]?.kind === 'hunk' &&
      parsed[1]?.kind === 'context' &&
      parsed[2]?.kind === 'remove' &&
      parsed[3]?.kind === 'add' &&
      patch.length === 3 &&
      patch[0]?.mode === 'diff' &&
      patch[0]?.path === 'src/a.ts' &&
      patch[0]?.addedLines === 1 &&
      patch[0]?.removedLines === 1 &&
      patch[1]?.mode === 'write' &&
      patch[1]?.path === 'b.ts' &&
      patch[1]?.content === 'hello' &&
      patch[2]?.path === 'c.ts' &&
      patch[2]?.diffLines?.[0]?.kind === 'meta' &&
      parseUnifiedDiff('').length === 0 &&
      parseApplyPatch('*** Begin Patch\n*** End Patch').length === 0
    );
  }
  if (id === 'diff_multi_file') {
    const multi = splitMultiFileUnifiedDiff(
      'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y',
    );
    const fallback = splitMultiFileUnifiedDiff('@@ -1 +1 @@\n-x\n+y', 'fallback.ts');
    const noSignal = splitMultiFileUnifiedDiff('just text\nwithout changes');
    const headerPlus = splitMultiFileUnifiedDiff('+++ b/from-plus.ts\n@@ -1 +1 @@\n-a\n+b');
    return (
      multi.length === 1 &&
      multi[0]?.path === 'a.ts' &&
      multi[0]?.addedLines === 1 &&
      multi[0]?.removedLines === 1 &&
      fallback.length === 1 &&
      fallback[0]?.path === 'fallback.ts' &&
      noSignal.length === 0 &&
      headerPlus.length === 1 &&
      headerPlus[0]?.path === 'from-plus.ts'
    );
  }
  if (id === 'diff_payload_detection') {
    return (
      looksLikeApplyPatch('*** Begin Patch\n*** Update File: a.ts') &&
      !looksLikeApplyPatch('*** Begin Patch\n*** End Patch') &&
      looksLikeUnifiedDiff('@@ -1 +1 @@\n-a\n+b') &&
      looksLikeUnifiedDiff('diff --git a/x b/x') &&
      looksLikeUnifiedDiff('--- a/x\n+++ b/x\n+a') &&
      !looksLikeUnifiedDiff('plain text') &&
      findDiffStringInPayload('@@ -1 +1 @@\n-a\n+b') === '@@ -1 +1 @@\n-a\n+b' &&
      findDiffStringInPayload('plain') === undefined &&
      findDiffStringInPayload({ diff: '@@ -1 +1 @@\n-a\n+b' }) === '@@ -1 +1 @@\n-a\n+b' &&
      findDiffStringInPayload({ details: { patch: '@@ -1 +1 @@\n-a\n+b' } }) !== undefined &&
      findDiffStringInPayload({ metadata: { unified: '@@ -1 +1 @@\n-a\n+b' } }) !== undefined &&
      findDiffStringInPayload({ input: '@@ -1 +1 @@\n-a\n+b' }) !== undefined &&
      findDiffStringInPayload({ diff: 'no' }) === undefined &&
      findDiffStringInPayload(null) === undefined
    );
  }
  if (id === 'extractor_acp_diff') {
    const entries = extractor('acp-structured-diff').extract({
      block: tc({ name: 'tool', result: [{ type: 'diff', path: 'a.ts', unified: '@@ -1 +1 @@\n-x\n+y' }] }),
      inputRec: {},
      resultRec: {},
      fallbackPath: 'fallback.ts',
    });
    const content = extractor('acp-structured-diff').extract({
      block: tc({ name: 'tool' }),
      inputRec: {},
      resultRec: {
        content: [
          { type: 'diff', file_path: 'c.ts', old_string: 'a', new_string: 'b' },
          { type: 'text', text: 'ignored' },
        ],
      },
      fallbackPath: undefined,
    });
    const fallback = extractor('acp-structured-diff').extract({
      block: tc({
        name: 'tool',
        result: [
          { type: 'diff', unified: '@@ -1 +1 @@\n-x\n+y' },
          { type: 'diff', old_string: 'a', new_string: 'b' },
        ],
      }),
      inputRec: {},
      resultRec: {},
      fallbackPath: 'fb.ts',
    });
    return (
      entries.length === 1 &&
      entries[0]?.path === 'a.ts' &&
      entries[0]?.mode === 'diff' &&
      content.length === 1 &&
      content[0]?.path === 'c.ts' &&
      content[0]?.addedLines === 1 &&
      fallback.length === 2 &&
      fallback[0]?.path === 'fb.ts' &&
      fallback[1]?.path === 'fb.ts'
    );
  }
  if (id === 'extractor_multi_chunk') {
    const entries = extractor('multi-chunk-edit').extract({
      block: tc({ name: 'tool' }),
      inputRec: {
        edits: [
          { old_string: 'a', new_string: 'b', StartLine: 2, EndLine: 4 },
          { old_string: 'c', new_string: 'd' },
        ],
      },
      resultRec: {},
      fallbackPath: 'multi.ts',
    });
    const replacement = extractor('multi-chunk-edit').extract({
      block: tc({ name: 'tool' }),
      inputRec: {
        ReplacementChunks: [{ new_string: 'x' }],
      },
      resultRec: {},
      fallbackPath: undefined,
    });
    const noChunks = extractor('multi-chunk-edit').extract({
      block: tc({ name: 'tool' }),
      inputRec: { edits: [] },
      resultRec: {},
      fallbackPath: 'x.ts',
    });
    const invalidChunk = extractor('multi-chunk-edit').extract({
      block: tc({ name: 'tool' }),
      inputRec: { edits: [{ StartLine: 1 }] },
      resultRec: {},
      fallbackPath: 'x.ts',
    });
    const lines = entries[0]?.diffLines ?? [];
    return (
      entries.length === 1 &&
      entries[0]?.path === 'multi.ts' &&
      entries[0]?.mode === 'edit' &&
      lines.some((line) => line.kind === 'hunk' && line.text.includes('lines 2-4')) &&
      lines.some((line) => line.kind === 'hunk' && line.text.includes('chunk 2')) &&
      lines.some((line) => line.kind === 'add' && line.text === 'b') &&
      replacement.length === 1 &&
      replacement[0]?.path === 'file' &&
      noChunks.length === 0 &&
      invalidChunk.length === 0
    );
  }
  if (id === 'extractor_input_pair') {
    const pair = extractor('input-diff-pair').extract({
      block: tc({ name: 'tool' }),
      inputRec: { old_string: 'a', new_string: 'b' },
      resultRec: {},
      fallbackPath: 'pair.ts',
    });
    const missing = extractor('input-diff-pair').extract({
      block: tc({ name: 'tool' }),
      inputRec: { old_string: 'a' },
      resultRec: {},
      fallbackPath: 'pair.ts',
    });
    const noInput = extractor('input-diff-pair').extract({
      block: tc({ name: 'tool' }),
      inputRec: undefined,
      resultRec: {},
      fallbackPath: 'pair.ts',
    });
    return (
      pair.length === 1 &&
      pair[0]?.path === 'pair.ts' &&
      pair[0]?.mode === 'edit' &&
      pair[0]?.addedLines === 1 &&
      pair[0]?.removedLines === 1 &&
      missing.length === 0 &&
      noInput.length === 0
    );
  }
  if (id === 'extractor_result_shapes') {
    const filediff = extractor('result-filediff-or-structured-patch').extract({
      block: tc({ name: 'tool' }),
      inputRec: {},
      resultRec: {
        metadata: { filediff: { before: 'a', after: 'b', file: 'meta.ts' } },
      },
      fallbackPath: undefined,
    });
    const structured = extractor('result-filediff-or-structured-patch').extract({
      block: tc({ name: 'tool' }),
      inputRec: {},
      resultRec: {
        file_path: 's.ts',
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
      },
      fallbackPath: undefined,
    });
    const resPair = extractor('result-filediff-or-structured-patch').extract({
      block: tc({ name: 'tool' }),
      inputRec: {},
      resultRec: { old_string: 'a', new_string: 'b' },
      fallbackPath: 'res.ts',
    });
    const empty = extractor('result-filediff-or-structured-patch').extract({
      block: tc({ name: 'tool' }),
      inputRec: {},
      resultRec: undefined,
      fallbackPath: 'res.ts',
    });
    return (
      filediff.length === 1 &&
      filediff[0]?.path === 'meta.ts' &&
      filediff[0]?.addedLines === 1 &&
      structured.length === 1 &&
      structured[0]?.path === 's.ts' &&
      structured[0]?.addedLines === 1 &&
      resPair.length === 1 &&
      resPair[0]?.path === 'res.ts' &&
      empty.length === 0
    );
  }
  if (id === 'extractor_patch_and_write') {
    const patchEntry = extractor('patch-payload').extract({
      block: tc({
        name: 'tool',
        input: '*** Begin Patch\n*** Update File: src/p.ts\n@@\n-x\n+y\n*** End Patch',
      }),
      inputRec: {},
      resultRec: {},
      fallbackPath: undefined,
    });
    const unified = extractor('patch-payload').extract({
      block: tc({ name: 'tool', output: '@@ -1 +1 @@\n-a\n+b' }),
      inputRec: {},
      resultRec: {},
      fallbackPath: 'u.ts',
    });
    const notPatch = extractor('patch-payload').extract({
      block: tc({ name: 'tool', input: 'hello' }),
      inputRec: {},
      resultRec: {},
      fallbackPath: 'u.ts',
    });
    const write = extractor('write-file').extract({
      block: tc({ name: 'write_file', input: { content: 'data' } }),
      inputRec: { content: 'data' },
      resultRec: {},
      fallbackPath: 'w.ts',
    });
    const writeNoPath = extractor('write-file').extract({
      block: tc({ name: 'bash', input: { content: 'data' } }),
      inputRec: { content: 'data' },
      resultRec: {},
      fallbackPath: undefined,
    });
    const writeNoContent = extractor('write-file').extract({
      block: tc({ name: 'write_file', input: {} }),
      inputRec: {},
      resultRec: {},
      fallbackPath: 'w.ts',
    });
    return (
      patchEntry.length === 1 &&
      patchEntry[0]?.path === 'src/p.ts' &&
      unified.length === 1 &&
      unified[0]?.path === 'u.ts' &&
      notPatch.length === 0 &&
      write.length === 1 &&
      write[0]?.mode === 'write' &&
      write[0]?.content === 'data' &&
      writeNoPath.length === 0 &&
      writeNoContent.length === 0
    );
  }
  if (id === 'parser_diff_blocks') {
    const diffBlock = (overrides?: Record<string, unknown>) =>
      ({ type: 'diff', path: 'a.ts', ...overrides }) as never;
    const parsedEdit = fileChangesFromDiffBlocks([diffBlock({ unified: '@@ -1 +1 @@\n-x\n+y' })]);
    const create = fileChangesFromDiffBlocks([
      diffBlock({ change: 'create', unified: '@@ -0,0 +1,2 @@\n+one\n+two' }),
    ]);
    const bareEdit = fileChangesFromDiffBlocks([
      diffBlock({ path: 'bare.ts', unified: '+add\n-rem\n keep' }),
    ]);
    const bareCreate = fileChangesFromDiffBlocks([
      diffBlock({ path: 'new.ts', change: 'create', unified: '+one\n+two' }),
    ]);
    const emptyCreate = fileChangesFromDiffBlocks([diffBlock({ path: 'empty.ts', change: 'create' })]);
    const emptyEdit = fileChangesFromDiffBlocks([diffBlock({ path: 'e.ts' })]);
    return (
      fileChangesFromDiffBlocks(undefined).length === 0 &&
      fileChangesFromDiffBlocks([]).length === 0 &&
      parsedEdit.length === 1 &&
      parsedEdit[0]?.mode === 'edit' &&
      parsedEdit[0]?.addedLines === 1 &&
      create.length === 1 &&
      create[0]?.mode === 'write' &&
      create[0]?.content === 'one\ntwo' &&
      bareEdit.length === 1 &&
      bareEdit[0]?.path === 'bare.ts' &&
      bareEdit[0]?.mode === 'edit' &&
      bareEdit[0]?.addedLines === 1 &&
      bareEdit[0]?.removedLines === 1 &&
      bareCreate.length === 1 &&
      bareCreate[0]?.mode === 'write' &&
      bareCreate[0]?.content === 'one\ntwo' &&
      emptyCreate.length === 1 &&
      emptyCreate[0]?.mode === 'write' &&
      emptyCreate[0]?.content === '' &&
      emptyEdit.length === 1 &&
      emptyEdit[0]?.mode === 'edit' &&
      emptyEdit[0]?.diffLines?.length === 0
    );
  }
  if (id === 'parser_tool_call_pipeline') {
    const readonly = extractFileChangesFromToolCall(tc({ name: 'read_file', input: { file_path: '/a' } }));
    const explicit = extractFileChangesFromToolCall(
      tc({ name: 'custom', kind: 'read', input: { old_string: 'a', new_string: 'b' } }),
    );
    const fromTitle = extractFileChangesFromToolCall(
      tc({ name: 'edit_file', input: { old_string: 'a', new_string: 'b' }, title: 'File src/t.ts' }),
    );
    const fromLocation = extractFileChangesFromToolCall(
      tc({
        name: 'edit_file',
        input: { old_string: 'a', new_string: 'b' },
        locations: [{ path: 'loc.ts' }],
      }),
    );
    const partial = extractFileChangesFromToolCall(
      tc({
        name: 'edit_file',
        input: '{"file_path":"p.ts","old_string":"a","new_string":"trunc',
      }),
    );
    const customExtractor = {
      id: 'test',
      extract: () => [
        {
          mode: 'edit' as const,
          path: 'custom.ts',
          language: 'ts',
          diffLines: [],
          addedLines: 0,
          removedLines: 0,
        },
      ],
    };
    const custom = extractFileChangesFromToolCall(tc({ name: 'tool' }), [customExtractor]);
    const linked = extractFileChangesFromToolCall(
      tc({ name: 'tool', input: { note: 'x' } }),
      [],
      [{ type: 'diff', path: 'linked.ts', unified: '@@ -1 +1 @@\n-a\n+b' } as never],
    );
    return (
      readonly.length === 0 &&
      explicit.length === 0 &&
      fromTitle.length === 1 &&
      fromTitle[0]?.path === 'src/t.ts' &&
      fromTitle[0]?.mode === 'edit' &&
      fromLocation.length === 1 &&
      fromLocation[0]?.path === 'loc.ts' &&
      partial.length === 1 &&
      partial[0]?.path === 'p.ts' &&
      partial[0]?.addedLines === 1 &&
      custom.length === 1 &&
      custom[0]?.path === 'custom.ts' &&
      linked.length === 1 &&
      linked[0]?.path === 'linked.ts'
    );
  }
  if (id === 'extractor_flags_and_path') {
    return (
      cleanPathFromTitle('File src/a.ts') === 'src/a.ts' &&
      cleanPathFromTitle('edit_edit') === undefined &&
      cleanPathFromTitle('src/a.ts') === 'src/a.ts' &&
      cleanPathFromTitle('Edit: no path') === undefined
    );
  }
  if (id === 'markdown_incremental') {
    const pairs: ReadonlyArray<[string, string]> = [
      ['# T\n\nbody\n\nmore', '# T\n\nbody\n\nmore\n\nnew tail'],
      ['# T\n\nbody\n\nmore', '# T\n\nbody\n\nmore\n\n[ref]: http://example.com'],
      ['hello world', 'hello world'],
      ['hello world', 'hello world and more'],
      ['# T\n\nbody', '# T\n\nbody and more'],
    ];
    for (const [prevText, nextText] of pairs) {
      const prevTokens = incrementalLex(null, prevText);
      const incremental = incrementalLex({ text: prevText, tokens: prevTokens }, nextText);
      const full = incrementalLex(null, nextText);
      if (JSON.stringify(incremental) !== JSON.stringify(full)) return false;
    }
    const tokens = incrementalLex(null, '# T\n\nbody');
    return incrementalLex({ text: '# T\n\nbody', tokens }, '# T\n\nbody') === tokens;
  }
  if (id === 'markdown_cache_hit') {
    const text = '# Cache\n\nunique-body-one';
    const first = lexMarkdownIncremental(text);
    const second = lexMarkdownIncremental(text);
    const extended = lexMarkdownIncremental(`${text}\n\nmore`);
    const fullExtended = incrementalLex(null, `${text}\n\nmore`);
    return (
      first === second &&
      first.length > 0 &&
      JSON.stringify(extended) === JSON.stringify(fullExtended) &&
      markdownLexCacheEntries() <= MARKDOWN_LEX_CACHE_MAX_ENTRIES
    );
  }
  return false;
};

export const checkTranscriptCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const fillMarkdownCache = () => {
  if (lastCase !== 'none' || cacheFilled) return;
  for (let index = 0; index < 80; index += 1) {
    lexMarkdownIncremental(`# Fill ${index}\n\nbody-${index}`);
  }
  cacheFilled = true;
  cacheHolds = markdownLexCacheEntries() <= MARKDOWN_LEX_CACHE_MAX_ENTRIES;
};

export const transcriptCasesHold = () => lastCase === 'none' || caseHolds;

export const markdownCacheBounded = () =>
  markdownLexCacheEntries() <= MARKDOWN_LEX_CACHE_MAX_ENTRIES && (!cacheFilled || cacheHolds);

export type _TranscriptMessage = Message;
