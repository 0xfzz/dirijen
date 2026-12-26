import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeToolEvent } from '@dirijen/harness-kit';
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import { approvalDraft, createCodexAppServer, eventsFromNotification } from '../src/app-server.ts';
import { codexSpec } from '../src/codex.ts';
import { codexTools } from '../src/codex-tools.ts';
import {
  CODEX_AUTH,
  CODEX_PERMISSION_MODES,
  CODEX_THREAD_POLICY_BY_MODE,
  codexDescriptor,
} from '../src/descriptor.ts';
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

test('Codex descriptor matches manifest, package version, and both wrappers', () => {
  assert.equal(codexDescriptor.id, manifest.id);
  assert.equal(codexDescriptor.name, manifest.displayName);
  assert.equal(codexDescriptor.description, manifest.description);
  assert.equal(codexDescriptor.homepage, manifest.homepage);
  assert.equal(codexDescriptor.entry, manifest.entry);
  assert.equal(codexDescriptor.contractVersion, manifest.contractVersion);
  assert.equal(codexDescriptor.contractVersion, CONTRACT_VERSION);
  assert.equal(codexDescriptor.version, pkg.version);
  assert.deepEqual(Object.keys(manifest.settingsSchema.properties), [...codexDescriptor.settingsKeys]);
  assert.equal(manifest.settingsSchema.additionalProperties, false);

  const appServer = createCodexAppServer();
  assert.equal(codexSpec.id, codexDescriptor.id);
  assert.equal(appServer.id, codexDescriptor.id);
  assert.equal(codexSpec.name, codexDescriptor.name);
  assert.equal(appServer.name, codexDescriptor.name);
  assert.equal(codexSpec.homepage, codexDescriptor.homepage);
  assert.equal(appServer.homepage, codexDescriptor.homepage);
  assert.equal(codexSpec.probe.binary, codexDescriptor.binary);
  assert.equal(codexSpec.launch.argv[0], codexDescriptor.binary);
  assert.equal(codexSpec.login?.argv[0], codexDescriptor.binary);
  assert.equal(adapter.id, codexDescriptor.id);
  assert.equal(createAdapter().id, codexDescriptor.id);
});

test('Codex auth, compliance footer, and permission modes agree across exports', () => {
  const appServer = createCodexAppServer();
  assert.deepEqual(codexSpec.auth, CODEX_AUTH);
  assert.deepEqual(appServer.auth, CODEX_AUTH);
  assert.deepEqual(codexSpec.auth, appServer.auth);
  assert.equal(CODEX_AUTH.orchestratorConsumerOAuth, 'discouraged');

  assert.deepEqual(
    appServer.permissionModes?.().map((mode) => mode.id),
    ['ask', 'accept-edits', 'bypass'],
  );
  assert.deepEqual(codexSpec.permissions?.modes, CODEX_PERMISSION_MODES);
  assert.deepEqual(
    appServer.permissionModes?.().map((mode) => mode.id),
    Object.keys(codexSpec.permissions?.modes ?? {}),
  );
  assert.deepEqual(CODEX_THREAD_POLICY_BY_MODE, {
    ask: { approvalPolicy: 'untrusted', sandbox: 'read-only' },
    'accept-edits': { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
    bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
  });
});

test('Codex MCP classification and apply_patch format preserve behavior', () => {
  assert.deepEqual(codexTools.classify({ name: 'mcp__docs__search' }), {
    operation: 'mcp',
    label: 'docs / search',
  });
  assert.deepEqual(codexTools.classify({ name: 'mcp:tracker:list' }), {
    operation: 'mcp',
    label: 'tracker / list',
  });
  assert.deepEqual(codexTools.classify({ name: 'server/tool' }), {
    operation: 'mcp',
    label: 'server/tool',
  });
  assert.equal(codexTools.classify({ name: 'src/app.ts' }), undefined);
  assert.equal(codexTools.classify({ name: 'src/components', kind: 'edit' }), undefined);
  assert.deepEqual(codexTools.classify({ name: 'server/tool', kind: 'other' }), {
    operation: 'mcp',
    label: 'server/tool',
  });

  const patch = [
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
  const normalized = normalizeToolEvent(
    { type: 'tool.call', id: 'p1', name: 'apply_patch', input: patch },
    codexTools,
  );
  assert.equal(normalized.type, 'tool.call');
  if (normalized.type === 'tool.call') {
    assert.equal(normalized.activity?.operation, 'edit');
    assert.deepEqual(
      normalized.activity?.changes?.map((change) => [change.path, change.change]),
      [
        ['src/a.ts', 'edit'],
        ['src/b.ts', 'create'],
        ['src/old.ts', 'delete'],
      ],
    );
    assert.equal(normalized.activity?.changes?.[0]?.addedLines, 1);
    assert.equal(normalized.activity?.changes?.[0]?.removedLines, 1);
    assert.equal(normalized.activity?.changes?.[1]?.addedLines, 1);
  }

  const mcpResult = eventsFromNotification('item/started', {
    item: { type: 'mcpToolCall', id: 'm1', server: 'docs', tool: 'search', arguments: {} },
  });
  assert.equal(mcpResult[0]?.type, 'tool.call');
  if (mcpResult[0]?.type === 'tool.call') {
    assert.equal(mcpResult[0].activity?.operation, 'mcp');
  }

  const approval = approvalDraft({ id: 1, method: 'item/commandExecution/requestApproval', params: {} });
  assert.equal(approval?.kind, 'permission');
});
