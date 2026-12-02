import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listOpencodeMcpServers } from '../src/opencode-mcp.ts';

test('listOpencodeMcpServers reads user + project json/jsonc configs, merges project > user, and strips secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-mcp-'));
  const userDir = join(dir, 'home', '.config', 'opencode');
  const cwd = join(dir, 'project');
  try {
    await mkdir(userDir, { recursive: true });
    await mkdir(cwd, { recursive: true });

    await writeFile(
      join(userDir, 'opencode.jsonc'),
      `{
        // user JSONC config
        "mcp": {
          "tracker": {
            "type": "local",
            "command": ["/home/tester/tracker/run.sh", "--secret", "MY_TOKEN"],
            "enabled": true,
            "environment": { "TRACKER_SECRET": "USER_ENV_SECRET" },
          },
          "runner": {
            "type": "local",
            "command": ["npx", "-y", "@example/runner-mcp"],
            "enabled": false,
          },
        },
      }`,
    );

    await writeFile(
      join(cwd, 'opencode.json'),
      JSON.stringify({
        mcp: {
          tracker: {
            type: 'remote',
            url: 'https://user:pw@tracker.example.com/mcp?api_key=PROJECT_SECRET',
            enabled: true,
          },
        },
      }),
    );

    const servers = await listOpencodeMcpServers({ cwd, homeDir: join(dir, 'home') });
    const raw = JSON.stringify(servers);
    assert.equal(raw.includes('MY_TOKEN'), false);
    assert.equal(raw.includes('USER_ENV_SECRET'), false);
    assert.equal(raw.includes('PROJECT_SECRET'), false);

    assert.deepEqual(servers, [
      {
        name: 'runner',
        status: 'disabled',
        source: 'config',
        transport: 'stdio',
        target: 'npx @example/runner-mcp',
        scope: 'user',
      },
      {
        name: 'tracker',
        status: 'configured',
        source: 'config',
        transport: 'http',
        target: 'https://tracker.example.com',
        scope: 'project',
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
