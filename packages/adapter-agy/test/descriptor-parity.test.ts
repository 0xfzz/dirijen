import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeToolEvent } from '@dirijen/harness-kit';
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import { agySpec } from '../src/agy.ts';
import { backgroundFromUpdate } from '../src/agy-markers.ts';
import { agyTools } from '../src/agy-tools.ts';
import { AGY_AUTH, agyDescriptor } from '../src/descriptor.ts';
import adapter, { createAdapter } from '../src/index.ts';

const manifest = JSON.parse(await readFile(new URL('../dirijen.adapter.json', import.meta.url), 'utf8')) as {
  id: string;
  displayName: string;
  description: string;
  homepage: string;
  entry: string;
  contractVersion: number;
  settingsSchema: { properties: Record<string, unknown>; additionalProperties: boolean };
};
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

test('Agy descriptor matches manifest, package version, and spec/adapter metadata', () => {
  assert.equal(agyDescriptor.id, manifest.id);
  assert.equal(agyDescriptor.name, manifest.displayName);
  assert.equal(agyDescriptor.description, manifest.description);
  assert.equal(agyDescriptor.homepage, manifest.homepage);
  assert.equal(agyDescriptor.entry, manifest.entry);
  assert.equal(agyDescriptor.contractVersion, manifest.contractVersion);
  assert.equal(agyDescriptor.contractVersion, CONTRACT_VERSION);
  assert.equal(agyDescriptor.version, pkg.version);
  assert.deepEqual(Object.keys(manifest.settingsSchema.properties), [...agyDescriptor.settingsKeys]);
  assert.equal(manifest.settingsSchema.additionalProperties, false);

  assert.equal(agySpec.id, agyDescriptor.id);
  assert.equal(agySpec.name, agyDescriptor.name);
  assert.equal(agySpec.homepage, agyDescriptor.homepage);
  assert.equal(agySpec.probe.binary, agyDescriptor.binary);
  assert.equal(agySpec.login?.argv[0], agyDescriptor.binary);
  assert.deepEqual(agySpec.argv.slice(1), [...agyDescriptor.acpArgs]);
  assert.deepEqual(agySpec.auth, AGY_AUTH);
  assert.equal(adapter.id, agyDescriptor.id);
  assert.equal(createAdapter().id, agyDescriptor.id);
});

test('Agy path-bearing ACP titles stay native tools, not MCP', () => {
  assert.deepEqual(
    agyTools.classify({
      name: 'Edit /workspace/src/app.ts',
      title: 'Edit /workspace/src/app.ts',
      kind: 'edit',
    }),
    { operation: 'edit' },
  );
  assert.equal(agyTools.classify({ name: 'src/app.ts' }), undefined);
  assert.equal(agyTools.classify({ name: 'src/components', kind: 'read' }), undefined);

  const edit = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'e_path',
      name: 'Edit /workspace/src/app.ts',
      title: 'Edit /workspace/src/app.ts',
      kind: 'edit',
      input: { Path: '/workspace/src/app.ts' },
    },
    agyTools,
  );
  assert.equal(edit.type, 'tool.call');
  assert.equal(edit.type === 'tool.call' ? edit.activity?.operation : undefined, 'edit');
});

test('Agy MCP classification, vendor payload aliases, and shared ACP text marker agree', () => {
  assert.deepEqual(agyTools.classify({ name: 'mcp__docs__search' }), {
    operation: 'mcp',
    label: 'docs / search',
  });
  assert.deepEqual(agyTools.classify({ name: 'mcp:tracker:list' }), {
    operation: 'mcp',
    label: 'tracker / list',
  });
  assert.deepEqual(agyTools.classify({ name: 'server/tool' }), {
    operation: 'mcp',
    label: 'server/tool',
  });

  const edit = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'e1',
      name: 'edit_file',
      input: { Path: '/w/a.ts', Target: 'old', Replacement: 'new' },
    },
    agyTools,
  );
  assert.equal(edit.type, 'tool.call');
  if (edit.type === 'tool.call') {
    assert.equal(edit.activity?.operation, 'edit');
    assert.equal(edit.activity?.changes?.[0]?.path, '/w/a.ts');
    assert.equal(edit.activity?.changes?.[0]?.change, 'edit');
  }

  const read = normalizeToolEvent(
    { type: 'tool.call', id: 'r1', name: 'read_file', input: { Path: '/w/r.ts' } },
    agyTools,
  );
  assert.equal(read.type, 'tool.call');
  if (read.type === 'tool.call') {
    assert.deepEqual(read.activity?.subject, { type: 'file', path: '/w/r.ts' });
  }

  const background = backgroundFromUpdate({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    kind: 'execute',
    name: 'run_command',
    content: [{ content: { text: 'Tool is running as a background task with task id: conv/task-9' } }],
  });
  assert.deepEqual(background, [{ type: 'task.started', taskId: 'conv/task-9', kind: 'shell' }]);
});
