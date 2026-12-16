import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  compileRules,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  sanitizeMcpTarget,
  stripJsonc,
} from '@dirijen/exec';

test('normalizeMcpStatus maps heterogeneous vendor statuses via lookup table', () => {
  assert.equal(normalizeMcpStatus('connected'), 'connected');
  assert.equal(normalizeMcpStatus('ready'), 'connected');
  assert.equal(normalizeMcpStatus('starting'), 'connecting');
  assert.equal(normalizeMcpStatus('notStarted'), 'configured');
  assert.equal(normalizeMcpStatus('enabled'), 'configured');
  assert.equal(normalizeMcpStatus('authenticationRequired'), 'needs_auth');
  assert.equal(normalizeMcpStatus('needs-auth'), 'needs_auth');
  assert.equal(normalizeMcpStatus('cancelled'), 'failed');
  assert.equal(normalizeMcpStatus('disabled'), 'disabled');
  assert.equal(normalizeMcpStatus(undefined), 'configured');
});

test('sanitizeMcpTarget redacts secrets, URL query params, userinfo, and paths', () => {
  assert.equal(
    sanitizeMcpTarget({ url: 'https://user:pass@mcp.example.com:8443/sse?token=secret#frag' }),
    'https://mcp.example.com:8443',
  );
  assert.equal(
    sanitizeMcpTarget({ command: '/home/secret/.local/bin/mcp-tracker', args: ['--token', 'xyz'] }),
    'mcp-tracker',
  );
  assert.equal(
    sanitizeMcpTarget({ command: ['npx', '-y', '@modelcontextprotocol/server-filesystem', '/tmp'] }),
    'npx @modelcontextprotocol/server-filesystem',
  );
  assert.equal(sanitizeMcpTarget({ command: 'env', args: ['API_KEY=supersecret', 'node'] }), 'env node');
});

test('mcpStatusesFromRecord maps standard server records without exposing env secrets', () => {
  const toolGroups = new Map([['gdrive', ['list_files', 'read_file']]]);
  const statuses = mcpStatusesFromRecord(
    {
      gdrive: {
        command: 'npx',
        args: ['-y', '@example/google-drive'],
        env: { GOOGLE_CLIENT_SECRET: 'TOP_SECRET' },
      },
      remote: {
        type: 'remote',
        url: 'https://mcp.internal.dev/mcp?apiKey=SECRET',
        headers: { Authorization: 'Bearer SECRET' },
        enabled: false,
      },
    },
    { source: 'config', scope: 'user', toolGroups },
  );

  const serialized = JSON.stringify(statuses);
  assert.equal(serialized.includes('TOP_SECRET'), false);
  assert.equal(serialized.includes('SECRET'), false);

  assert.deepEqual(statuses, [
    {
      name: 'gdrive',
      status: 'configured',
      source: 'config',
      transport: 'stdio',
      target: 'npx @example/google-drive',
      scope: 'user',
      tools: ['list_files', 'read_file'],
    },
    {
      name: 'remote',
      status: 'disabled',
      source: 'config',
      transport: 'http',
      target: 'https://mcp.internal.dev',
      scope: 'user',
    },
  ]);
});

test('stripJsonc + readJsonConfig handle comments and trailing commas while preserving URLs', async () => {
  const jsonc = `{
    // line comment with https://ignored.example
    "mcp": {
      "docs": {
        "type": "remote",
        "url": "https://docs.example.com/mcp", /* inline comment */
      },
    },
  }`;
  const clean = stripJsonc(jsonc);
  assert.equal(JSON.parse(clean).mcp.docs.url, 'https://docs.example.com/mcp');

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-mcp-'));
  try {
    const file = join(dir, 'opencode.jsonc');
    await writeFile(file, jsonc);
    const parsed = await readJsonConfig(file, { allowJsonc: true });
    assert.ok(parsed?.['mcp']);
    assert.equal(await readJsonConfig(join(dir, 'missing.json')), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('compileRules emits side-band mcp.servers alongside session.started and commands', async () => {
  const mapLine = compileRules(
    [
      {
        when: (l) => l['type'] === 'init',
        event: 'session.started',
        set: { sessionId: (l) => String(l['sid']) },
      },
    ],
    {
      format: 'ndjson',
      structured: false,
      attention: { interactive: false, canAsk: false, onNoAnswer: 'deny' },
      cwd: '/tmp',
      commands: (l) => (l['type'] === 'init' ? [{ name: 'help', description: 'Help' }] : undefined),
      mcp: (l) =>
        l['type'] === 'init'
          ? [{ name: 'tracker', status: 'connected', source: 'runtime', tools: ['list_projects'] }]
          : undefined,
    },
  );

  const first = await mapLine(JSON.stringify({ type: 'init', sid: 's-1' }));
  assert.deepEqual(
    first.map((e) => e.type),
    ['session.started', 'commands', 'mcp.servers'],
  );

  // Repeated init skips duplicate session.started but still emits sidebands.
  const second = await mapLine(JSON.stringify({ type: 'init', sid: 's-1' }));
  assert.deepEqual(
    second.map((e) => e.type),
    ['commands', 'mcp.servers'],
  );
});
