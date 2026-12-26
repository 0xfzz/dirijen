import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeToolEvent } from '@dirijen/harness-kit';
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import { claudeSpec } from '../src/claude.ts';
import { claudeTools } from '../src/claude-tools.ts';
import { classifyClaudeTool } from '../src/claude-tools-pure.ts';
import { claudeDescriptor } from '../src/descriptor.ts';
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

test('Claude descriptor matches manifest, package version, and adapter metadata', () => {
  assert.equal(claudeDescriptor.id, manifest.id);
  assert.equal(claudeDescriptor.name, manifest.displayName);
  assert.equal(claudeDescriptor.description, manifest.description);
  assert.equal(claudeDescriptor.homepage, manifest.homepage);
  assert.equal(claudeDescriptor.entry, manifest.entry);
  assert.equal(claudeDescriptor.contractVersion, manifest.contractVersion);
  assert.equal(claudeDescriptor.contractVersion, CONTRACT_VERSION);
  assert.equal(claudeDescriptor.version, pkg.version);
  assert.deepEqual(Object.keys(manifest.settingsSchema.properties), [...claudeDescriptor.settingsKeys]);
  assert.equal(manifest.settingsSchema.additionalProperties, false);

  assert.equal(claudeSpec.id, claudeDescriptor.id);
  assert.equal(claudeSpec.name, claudeDescriptor.name);
  assert.equal(claudeSpec.homepage, claudeDescriptor.homepage);
  assert.equal(claudeSpec.probe.binary, claudeDescriptor.binary);
  assert.equal(claudeSpec.login?.argv[0], claudeDescriptor.binary);
  assert.equal(claudeSpec.launch.argv[0], claudeDescriptor.binary);
  assert.equal(adapter.id, claudeDescriptor.id);
  assert.equal(adapter.name, claudeDescriptor.name);
  assert.equal(createAdapter().id, claudeDescriptor.id);
});

test('Claude MCP classification uses canonical protocol labels', () => {
  assert.deepEqual(classifyClaudeTool('mcp__docs__search'), {
    operation: 'mcp',
    label: 'docs / search',
  });
  assert.deepEqual(classifyClaudeTool('mcp:tracker:list'), {
    operation: 'mcp',
    label: 'tracker / list',
  });
  assert.deepEqual(classifyClaudeTool('docs/search'), { operation: 'mcp', label: 'docs/search' });
  assert.equal(classifyClaudeTool('src/app.ts'), undefined);
  assert.equal(classifyClaudeTool('Edit /workspace/src/app.ts'), undefined);
});

test('Claude tool formats preserve file alias and write-content extraction', () => {
  const edit = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'e1',
      name: 'Edit',
      input: { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' },
    },
    claudeTools,
  );
  assert.equal(edit.type, 'tool.call');
  if (edit.type === 'tool.call') {
    assert.equal(edit.activity?.operation, 'edit');
    assert.deepEqual(edit.activity?.subject, { type: 'file', path: '/w/a.ts' });
    assert.equal(edit.activity?.changes?.[0]?.path, '/w/a.ts');
    assert.equal(edit.activity?.changes?.[0]?.change, 'edit');
  }

  const write = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'w1',
      name: 'Write',
      input: { file_path: '/w/new.ts', content: 'hello\n' },
    },
    claudeTools,
  );
  assert.equal(write.type, 'tool.call');
  if (write.type === 'tool.call') {
    assert.equal(write.activity?.operation, 'write');
    assert.equal(write.activity?.changes?.[0]?.change, 'create');
    assert.equal(write.activity?.changes?.[0]?.path, '/w/new.ts');
  }
});
