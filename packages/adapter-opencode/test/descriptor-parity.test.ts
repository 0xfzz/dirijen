import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeToolEvent } from '@dirijen/harness-kit';
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import { OPENCODE_AUTH, opencodeDescriptor } from '../src/descriptor.ts';
import adapter, { createAdapter, opencodeAcpSpec, opencodeSpec } from '../src/index.ts';
import { backgroundFromMarker, opencodeChildFrame } from '../src/opencode-acp.ts';
import { opencodeTools } from '../src/opencode-tools.ts';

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

test('OpenCode descriptor matches manifest, package version, and both specs', () => {
  assert.equal(opencodeDescriptor.id, manifest.id);
  assert.equal(opencodeDescriptor.name, manifest.displayName);
  assert.equal(opencodeDescriptor.description, manifest.description);
  assert.equal(opencodeDescriptor.homepage, manifest.homepage);
  assert.equal(opencodeDescriptor.entry, manifest.entry);
  assert.equal(opencodeDescriptor.contractVersion, manifest.contractVersion);
  assert.equal(opencodeDescriptor.contractVersion, CONTRACT_VERSION);
  assert.equal(opencodeDescriptor.version, pkg.version);
  assert.deepEqual(Object.keys(manifest.settingsSchema.properties), [...opencodeDescriptor.settingsKeys]);
  assert.equal(manifest.settingsSchema.additionalProperties, false);

  for (const spec of [opencodeSpec, opencodeAcpSpec]) {
    assert.equal(spec.id, opencodeDescriptor.id);
    assert.equal(spec.name, opencodeDescriptor.name);
    assert.equal(spec.homepage, opencodeDescriptor.homepage);
    assert.equal(spec.probe.binary, opencodeDescriptor.binary);
    assert.equal(spec.login?.argv[0], opencodeDescriptor.binary);
    assert.deepEqual(spec.auth, OPENCODE_AUTH);
  }
  assert.equal(opencodeSpec.launch.argv[0], opencodeDescriptor.binary);
  assert.equal(opencodeAcpSpec.argv[0], opencodeDescriptor.binary);
  assert.deepEqual(opencodeAcpSpec.argv.slice(1), [...opencodeDescriptor.acpArgs]);
  assert.equal(adapter.id, opencodeDescriptor.id);
  assert.equal(createAdapter().id, opencodeDescriptor.id);
});

test('OpenCode MCP classification and camelCase tool payload format match', () => {
  assert.deepEqual(opencodeTools.classify({ name: 'mcp__docs__search' }), {
    operation: 'mcp',
    label: 'docs / search',
  });
  assert.deepEqual(opencodeTools.classify({ name: 'mcp:tracker:list' }), {
    operation: 'mcp',
    label: 'tracker / list',
  });
  assert.deepEqual(opencodeTools.classify({ name: 'server/tool' }), {
    operation: 'mcp',
    label: 'server/tool',
  });
  assert.deepEqual(opencodeTools.classify({ name: 'Multiedit' }), {
    operation: 'edit',
    label: 'Edit',
  });

  const edit = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'e1',
      name: 'edit',
      input: { filePath: '/w/a.ts', oldString: 'old', newString: 'new' },
    },
    opencodeTools,
  );
  assert.equal(edit.type, 'tool.call');
  if (edit.type === 'tool.call') {
    assert.equal(edit.activity?.changes?.[0]?.path, '/w/a.ts');
    assert.equal(edit.activity?.changes?.[0]?.change, 'edit');
  }

  const filediff = normalizeToolEvent(
    {
      type: 'tool.result',
      id: 'r1',
      name: 'edit',
      status: 'ok',
      result: { metadata: { filediff: { file: '/w/f.ts', before: 'a', after: 'b' } } },
    },
    opencodeTools,
  );
  assert.equal(filediff.type, 'tool.result');
  if (filediff.type === 'tool.result') {
    assert.equal(filediff.activity?.changes?.[0]?.path, '/w/f.ts');
    assert.equal(filediff.activity?.changes?.[0]?.change, 'edit');
  }
});

test('OpenCode ACP path titles classify by kind instead of slash-MCP', () => {
  assert.equal(opencodeTools.classify({ name: 'tmp/opencode-acp-probe/work/.env', kind: 'read' }), undefined);
  assert.equal(opencodeTools.classify({ name: 'src/app.ts' }), undefined);
  assert.equal(opencodeTools.classify({ name: 'src/components', kind: 'read' }), undefined);
  assert.deepEqual(opencodeTools.classify({ name: 'server/tool', kind: 'other' }), {
    operation: 'mcp',
    label: 'server/tool',
  });

  const read = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'r_path',
      name: 'tmp/opencode-acp-probe/work/.env',
      title: 'tmp/opencode-acp-probe/work/.env',
      kind: 'read',
      input: { filePath: '/tmp/opencode-acp-probe/work/.env' },
    },
    opencodeTools,
  );
  assert.equal(read.type, 'tool.call');
  assert.equal(read.type === 'tool.call' ? read.activity?.operation : undefined, 'read');

  const shell = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 's_path',
      name: "printf 'hi' > /tmp/out.txt",
      title: "printf 'hi' > /tmp/out.txt",
      kind: 'execute',
      input: { command: "printf 'hi' > /tmp/out.txt" },
    },
    opencodeTools,
  );
  assert.equal(shell.type, 'tool.call');
  assert.equal(shell.type === 'tool.call' ? shell.activity?.operation : undefined, 'shell');
});

test('OpenCode background marker reads shared ACP content wrappers', () => {
  const events = backgroundFromMarker({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    kind: 'execute',
    content: [{ content: { text: 'Command moved to the background' } }],
    rawOutput: { metadata: { status: 'running', shellID: 'shell_42' } },
  });
  assert.deepEqual(events, [{ type: 'task.started', taskId: 'shell_42', kind: 'shell' }]);
  assert.equal(
    opencodeChildFrame({ childSessionId: 'child_1', type: 'status', status: 'created' })?.events[0]?.type,
    'subagent.started',
  );
});
