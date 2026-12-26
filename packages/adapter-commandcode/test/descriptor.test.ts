import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { isRecord, normalizeToolEvent, toolFileChangesFromInput } from '@dirijen/harness-kit';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { commandCodeToolFormats, commandCodeTools } from '../src/commandcode-tools.ts';
import { COMMAND_CODE_DESCRIPTOR } from '../src/descriptor.ts';
import {
  COMMAND_CODE_PROBE_AUTH,
  commandCodeAcpSpec,
  commandCodeModelCatalogRoot,
  commandCodeProjectsRoot,
} from '../src/index.ts';

const packageRoot = new URL('../', import.meta.url).pathname;

test('commandcode manifest, package metadata, and descriptor agree', async () => {
  const manifest = JSON.parse(await readFile(`${packageRoot}dirijen.adapter.json`, 'utf8')) as Record<
    string,
    unknown
  >;
  const pkg = JSON.parse(await readFile(`${packageRoot}package.json`, 'utf8')) as Record<string, unknown>;
  assert.equal(manifest['id'], COMMAND_CODE_DESCRIPTOR.id);
  assert.equal(manifest['displayName'], COMMAND_CODE_DESCRIPTOR.displayName);
  assert.equal(manifest['description'], COMMAND_CODE_DESCRIPTOR.description);
  assert.equal(manifest['homepage'], COMMAND_CODE_DESCRIPTOR.homepage);
  assert.equal(manifest['contractVersion'], COMMAND_CODE_DESCRIPTOR.contractVersion);
  assert.equal(manifest['entry'], COMMAND_CODE_DESCRIPTOR.entry);
  assert.equal(pkg['name'], '@dirijen/adapter-commandcode');
  const settings = manifest['settingsSchema'] as { properties?: Record<string, unknown> };
  for (const key of ['binary', 'extraArgs', 'env']) {
    assert.ok(settings.properties?.[key] !== undefined, `manifest settingsSchema exposes ${key}`);
  }
  await stat(`${packageRoot}assets/icon-light.svg`);
  await stat(`${packageRoot}assets/icon-dark.svg`);
});

test('commandcode descriptor drives spec identity, CLI args, probe auth, and data roots', () => {
  assert.equal(commandCodeAcpSpec.id, COMMAND_CODE_DESCRIPTOR.id);
  assert.equal(commandCodeAcpSpec.name, COMMAND_CODE_DESCRIPTOR.displayName);
  assert.equal(commandCodeAcpSpec.homepage, COMMAND_CODE_DESCRIPTOR.homepage);
  assert.deepEqual(commandCodeAcpSpec.argv, [
    COMMAND_CODE_DESCRIPTOR.binary,
    ...COMMAND_CODE_DESCRIPTOR.cli.acpArgs,
  ]);
  assert.deepEqual(commandCodeAcpSpec.login?.argv, [
    COMMAND_CODE_DESCRIPTOR.binary,
    ...COMMAND_CODE_DESCRIPTOR.cli.loginArgs,
  ]);
  assert.deepEqual(commandCodeAcpSpec.probe.version?.args, [...COMMAND_CODE_DESCRIPTOR.cli.versionArgs]);
  assert.deepEqual(commandCodeAcpSpec.models?.list?.args, [...COMMAND_CODE_DESCRIPTOR.cli.listModelsArgs]);
  assert.equal(COMMAND_CODE_PROBE_AUTH.kind, 'anyOf');
  if (COMMAND_CODE_PROBE_AUTH.kind === 'anyOf') {
    const fileCheck = COMMAND_CODE_PROBE_AUTH.checks.find((check) => check.kind === 'file');
    assert.equal(fileCheck?.kind === 'file' ? fileCheck.path : undefined, '~/.commandcode/auth.json');
    const commandCheck = COMMAND_CODE_PROBE_AUTH.checks.find((check) => check.kind === 'command');
    assert.deepEqual(commandCheck?.kind === 'command' ? commandCheck.args : undefined, [
      ...COMMAND_CODE_DESCRIPTOR.cli.authStatusArgs,
    ]);
    assert.equal(
      commandCheck?.kind === 'command' ? commandCheck.timeoutMs : undefined,
      COMMAND_CODE_DESCRIPTOR.timeouts.authStatusMs,
    );
  }
  assert.equal(commandCodeProjectsRoot({ HOME: '/home/user' }), '/home/user/.commandcode/projects');
  assert.equal(
    commandCodeModelCatalogRoot({ HOME: '/home/user' }),
    '/home/user/.commandcode/cache/model-catalog/v1',
  );
});

test('commandcode tool formats preserve file-change and subject behavior', () => {
  assert.equal(commandCodeTools.formats, commandCodeToolFormats);
  const legacyCommandCodeTools = {
    classify: commandCodeTools.classify,
    describeInput(input: unknown, classified: { operation: string }) {
      const rec = isRecord(input) ? input : undefined;
      if (rec && (classified.operation === 'edit' || classified.operation === 'write')) {
        const changes = toolFileChangesFromInput(rec, {
          allowWrite: classified.operation === 'write',
        });
        if (changes.length > 0) return { changes };
      }
      return {};
    },
  };
  const events: AgentEvent[] = [
    {
      type: 'tool.call',
      id: 'edit-1',
      name: 'edit_file',
      input: { file_path: '/workspace/a.ts', old_string: 'a', new_string: 'b' },
    },
    {
      type: 'tool.call',
      id: 'edit-2',
      name: 'edit_file',
      input: { file_path: '/workspace/c.ts', old_str: 'x', new_str: 'y' },
    },
    {
      type: 'tool.call',
      id: 'write-1',
      name: 'write_file',
      input: { file_path: '/workspace/b.ts', file_content: 'hello' },
    },
    {
      type: 'tool.call',
      id: 'grep-1',
      name: 'grep_search',
      input: { pattern: 'needle', path: '/workspace/src', glob: '*.ts' },
    },
    {
      type: 'tool.call',
      id: 'list-1',
      name: 'list_dir',
      input: { file_path: '/workspace/src' },
    },
    {
      type: 'tool.call',
      id: 'shell-1',
      name: 'run_command',
      input: { command: 'ls -la', cwd: '/workspace' },
    },
    {
      type: 'tool.call',
      id: 'agent-1',
      name: 'agent',
      input: { agent_id: 'bg-1', description: 'Inspect tree' },
    },
  ];

  for (const [index, event] of events.entries()) {
    assert.deepEqual(
      normalizeToolEvent(event, commandCodeTools),
      normalizeToolEvent(event, legacyCommandCodeTools),
      `commandcode format parity for #${index}`,
    );
  }

  const edit = normalizeToolEvent(events[0]!, commandCodeTools);
  assert.equal(edit.type === 'tool.call' ? edit.activity?.changes?.[0]?.path : undefined, '/workspace/a.ts');
  assert.equal(
    toolFileChangesFromInput(events[2]?.type === 'tool.call' ? events[2].input : undefined, {
      allowWrite: true,
      formats: commandCodeToolFormats,
    })[0]?.change,
    'create',
  );
});

test('commandcode MCP classifier uses the protocol naming rules', () => {
  assert.deepEqual(commandCodeTools.classify({ name: 'mcp__acme_inventory__reserve_item' }), {
    operation: 'mcp',
    label: 'acme_inventory / reserve_item',
  });
  assert.deepEqual(commandCodeTools.classify({ name: 'mcp:acme:reserve' }), {
    operation: 'mcp',
    label: 'acme / reserve',
  });
  assert.deepEqual(commandCodeTools.classify({ name: 'vendor/tool' }), {
    operation: 'mcp',
    label: 'vendor/tool',
  });
  assert.deepEqual(commandCodeTools.classify({ name: 'mcp__malformed' }), {
    operation: 'mcp',
    label: 'mcp__malformed',
  });
});

test('commandcode ACP titles with file paths classify as native tools, not MCP', () => {
  // ACP omits `name` for Command Code tool calls, so the transport falls back
  // to `title`; its file-path suffix must not trip the slash-MCP heuristic.
  assert.deepEqual(
    commandCodeTools.classify({
      name: 'Edit /workspace/src/app.ts',
      title: 'Edit /workspace/src/app.ts',
      kind: 'edit',
    }),
    { operation: 'edit', label: 'Edit' },
  );
  assert.deepEqual(
    commandCodeTools.classify({
      name: 'Read /workspace/src/app.ts',
      title: 'Read /workspace/src/app.ts',
    }),
    { operation: 'read', label: 'Read' },
  );
  assert.equal(
    commandCodeTools.classify({ name: 'Patch /workspace/src/app.ts', kind: 'edit' }),
    undefined,
    'unknown path-bearing titles fall through to the canonical ACP kind',
  );

  const normalized = normalizeToolEvent(
    {
      type: 'tool.call',
      id: 'call_edit',
      name: 'Edit /workspace/src/app.ts',
      title: 'Edit /workspace/src/app.ts',
      kind: 'edit',
      input: { file_path: '/workspace/src/app.ts' },
      locations: [{ path: '/workspace/src/app.ts' }],
    },
    commandCodeTools,
  );
  assert.equal(normalized.type, 'tool.call');
  assert.equal(normalized.type === 'tool.call' ? normalized.activity?.operation : undefined, 'edit');
  assert.equal(normalized.type === 'tool.call' ? normalized.activity?.label : undefined, 'Edit');
  assert.equal(normalized.type === 'tool.call' ? normalized.activity?.subject?.type : undefined, 'file');
});
