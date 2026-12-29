/**
 * SEP-2640 MCP Skills extension + fallback skill_load/agent_guide tools:
 * manifests, digests/sizes, dynamic recipe rendering, strict URI containment,
 * and host bridge `/v1/skills` dispatch.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '@dirijen/platform';
import {
  buildSkillAsset,
  createSkillRegistry,
  createStaticSkillAssetLoader,
  type RenderedSkill,
  renderSkillAsset,
  type SkillSummary,
} from '@dirijen/runtime';
import { type BridgeFetch, type BridgeFetchInit, createDirijenMcpServer } from '../src/mcp/index.ts';

const AGENT_SKILL = buildSkillAsset('dirijen-agent', [
  {
    path: 'SKILL.md',
    content: [
      '---',
      'name: dirijen-agent',
      'description: Coordinate agents with MCP tools.',
      'triggers: coordination, spawn',
      'version: 1.2.0',
      '---',
      '',
      '# Agent guidance',
      'Use agent_guide for steps.',
      '',
    ].join('\n'),
  },
  {
    path: 'references/recovery.md',
    content: '# Recovery\nRetry safely with bounded waits.\n',
  },
]);

const RECALL_SKILL = buildSkillAsset('dirijen-recall', [
  {
    path: 'SKILL.md',
    content: [
      '---',
      'name: dirijen-recall',
      'description: Recover details from past sessions.',
      '---',
      '',
      '# Recall guidance',
      'Use recall_view full ranges.',
      '',
    ].join('\n'),
  },
]);

const RECIPE_SKILL = buildSkillAsset('dirijen-recipe-security-audit', [
  {
    path: 'SKILL.md',
    content: [
      '---',
      'name: dirijen-recipe-security-audit',
      'description: Security-audit a run over catalog-routed workers.',
      'version: 1',
      '---',
      '',
      '# Recipe {{recipe_id}}',
      'Run {{run_id}} in session {{session_id}}.',
      'role={{role}}',
      '{{tool_surface}}',
      '',
    ].join('\n'),
  },
  {
    path: 'references/error-codes.md',
    content: '# Errors\nFollow nextStep.\n',
  },
]);

function fixtureRegistry() {
  return createSkillRegistry(createStaticSkillAssetLoader([AGENT_SKILL, RECALL_SKILL, RECIPE_SKILL]));
}

function parseToolText(response: Record<string, unknown>): {
  readonly isError: boolean;
  readonly text: string;
  readonly json: unknown;
} {
  const result = response['result'] as { content: Array<{ text: string }>; isError?: boolean };
  const text = result.content[0]?.text ?? '';
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: result.isError === true, text, json };
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, 'object');
  assert.notEqual(value, null);
  assert.equal(Array.isArray(value), false);
  return value as Record<string, unknown>;
}

test('skills/list returns static complete manifests and dynamic recipe declaration', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    skillRegistry: fixtureRegistry(),
  });
  const list = await server.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} }),
  );
  assert.ok(list);
  const result = asRecord(list['result']);
  assert.equal(result['resultType'], 'complete');
  assert.equal(result['cacheScope'], 'private');
  assert.equal(typeof result['ttlMs'], 'number');
  const skills = result['skills'] as Array<Record<string, unknown>>;
  assert.equal(skills.length, 3);
  const agent = skills.find((skill) => asRecord(skill['frontmatter'])['name'] === 'dirijen-agent');
  assert.ok(agent);
  assert.equal(agent['uri'], 'skill://dirijen/dirijen-agent/SKILL.md');
  assert.equal(asRecord(agent['frontmatter'])['description'], 'Coordinate agents with MCP tools.');
  assert.equal(asRecord(agent['frontmatter'])['version'], '1.2.0');
  const manifest = agent['resources'] as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(manifest));
  assert.equal(manifest.length, 2);
  const skillFile = manifest.find((entry) => entry['uri'] === 'skill://dirijen/dirijen-agent/SKILL.md');
  assert.ok(skillFile);
  assert.equal(skillFile['digest'], `sha256:${sha256Hex(AGENT_SKILL.skillFile.content)}`);
  assert.equal(skillFile['size'], AGENT_SKILL.skillFile.bytes);
  const reference = manifest.find(
    (entry) => entry['uri'] === 'skill://dirijen/dirijen-agent/references/recovery.md',
  );
  assert.ok(reference);
  assert.equal(reference['digest'], `sha256:${sha256Hex('# Recovery\nRetry safely with bounded waits.\n')}`);

  const recipe = skills.find(
    (skill) => asRecord(skill['frontmatter'])['name'] === 'dirijen-recipe-security-audit',
  );
  assert.ok(recipe);
  assert.equal(recipe['resources'], 'dynamic');
});

test('skills/get and resources/read return matching bytes and verify digests', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    skillRegistry: fixtureRegistry(),
  });
  const get = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'skills/get',
      params: { uri: 'skill://dirijen/dirijen-agent/SKILL.md' },
    }),
  );
  assert.ok(get);
  const entry = asRecord(asRecord(get['result'])['skill']);
  assert.equal(entry['uri'], 'skill://dirijen/dirijen-agent/SKILL.md');
  const manifest = entry['resources'] as Array<{ uri: string; digest: string; size: number }>;
  for (const item of manifest) {
    const read = await server.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: item.uri },
      }),
    );
    assert.ok(read);
    const result = asRecord(read['result']);
    assert.equal(result['resultType'], 'complete');
    assert.equal(result['cacheScope'], 'public');
    const contents = result['contents'] as Array<Record<string, unknown>>;
    assert.equal(contents.length, 1);
    const text = String(contents[0]?.['text'] ?? '');
    assert.equal(contents[0]?.['uri'], item.uri);
    assert.equal(contents[0]?.['mimeType'], 'text/markdown');
    assert.equal(Buffer.byteLength(text, 'utf8'), item.size);
    assert.equal(`sha256:${sha256Hex(text)}`, item.digest);
  }

  const byName = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'skills/get',
      params: { name: 'dirijen-recall' },
    }),
  );
  assert.ok(byName);
  assert.equal(
    asRecord(asRecord(asRecord(byName['result'])['skill'])['frontmatter'])['name'],
    'dirijen-recall',
  );
});

test('skill URIs strictly reject traversal, percent-encoding, query/hash, and unknown skills', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    skillRegistry: fixtureRegistry(),
  });
  const badUris = [
    'skill://dirijen/dirijen-agent/../dirijen-recall/SKILL.md',
    'skill://dirijen/dirijen-agent/references/../SKILL.md',
    'skill://dirijen/dirijen-agent/%2e%2e/SKILL.md',
    'skill://dirijen/dirijen-agent/SKILL.md?raw=1',
    'skill://dirijen/dirijen-agent/SKILL.md#frag',
    'skill://dirijen/dirijen-agent\\SKILL.md',
    'skill://other/dirijen-agent/SKILL.md',
    'skill://dirijen/unknown-skill/SKILL.md',
    'skill://dirijen/dirijen-agent/references/missing.md',
  ];
  for (const [index, uri] of badUris.entries()) {
    const response = await server.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: `bad-${index}`,
        method: 'resources/read',
        params: { uri },
      }),
    );
    assert.ok(response, uri);
    const error = response['error'] as { code: number } | undefined;
    assert.equal(error?.code, -32602, `expected invalid params for ${uri}`);
  }
  const getFileUri = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 'get-ref',
      method: 'skills/get',
      params: { uri: 'skill://dirijen/dirijen-agent/references/recovery.md' },
    }),
  );
  assert.ok(getFileUri);
  assert.equal((getFileUri['error'] as { code: number }).code, -32602);
});

test('skill_load renders dynamic recipe context and agent_guide loads canonical sections', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    skillRegistry: fixtureRegistry(),
  });
  const loaded = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'skill_load', arguments: { name: 'dirijen-recipe-security-audit' } },
    }),
  );
  assert.ok(loaded);
  const loadedText = parseToolText(loaded);
  assert.equal(loadedText.isError, false);
  const skill = asRecord(loadedText.json);
  assert.equal(skill['resources'], 'dynamic');
  const skillFile = asRecord(skill['skillFile']);
  assert.match(String(skillFile['content']), /Run \(no active run\) in session ses_1\./);
  assert.match(String(skillFile['content']), /MCP tools are available in this session/);
  const unknown = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'skill_load', arguments: { name: 'nope' } },
    }),
  );
  assert.ok(unknown);
  const unknownText = parseToolText(unknown);
  assert.equal(unknownText.isError, true);
  assert.equal(asRecord(unknownText.json)['code'], 'SKILL_NOT_FOUND');

  const guideResponse = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'agent_guide', arguments: { section: 'coordination' } },
    }),
  );
  assert.ok(guideResponse);
  const guideText = parseToolText(guideResponse);
  assert.equal(guideText.isError, false);
  assert.match(String(asRecord(guideText.json)['content']), /# Agent guidance/);
  const recipeGuide = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'agent_guide', arguments: { recipe: 'security-audit' } },
    }),
  );
  assert.ok(recipeGuide);
  const recipeText = parseToolText(recipeGuide);
  assert.equal(recipeText.isError, false);
  assert.match(String(asRecord(recipeText.json)['content']), /ses_1/);
  const skillsGuide = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'agent_guide', arguments: { section: 'skills' } },
    }),
  );
  assert.ok(skillsGuide);
  const skillsText = parseToolText(skillsGuide);
  assert.equal((asRecord(skillsText.json)['skills'] as unknown[]).length, 3);

  const recipeIndex = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'agent_guide', arguments: { section: 'recipe' } },
    }),
  );
  assert.ok(recipeIndex);
  const recipeIndexText = parseToolText(recipeIndex);
  assert.equal(recipeIndexText.isError, false);
  const recipeIndexJson = asRecord(recipeIndexText.json);
  assert.equal(recipeIndexJson['section'], 'recipe');
  const recipes = recipeIndexJson['recipes'] as Array<Record<string, unknown>>;
  assert.equal(recipes.length, 1);
  assert.equal(recipes[0]?.['name'], 'dirijen-recipe-security-audit');
  assert.match(String(recipes[0]?.['description']), /Security-audit a run/);
  assert.equal(recipeIndexText.text.includes('orchestrator'), false);
});

test('bridge skills dispatch sends action/context and verifies served content', async () => {
  const rendered: RenderedSkill = renderSkillAsset(AGENT_SKILL, {});
  const summary: SkillSummary = {
    name: rendered.name,
    kind: rendered.kind,
    description: rendered.description,
    triggers: rendered.triggers,
    ...(rendered.version !== undefined ? { version: rendered.version } : {}),
    digest: rendered.digest,
    resources: rendered.resources,
  };
  const requests: Array<{ url: string; init: BridgeFetchInit; body: Record<string, unknown> }> = [];
  const fetchFake: BridgeFetch = async (url, init) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    requests.push({ url, init, body });
    let result: unknown;
    if (body['action'] === 'list') {
      result = [summary];
    } else if (body['action'] === 'get') {
      result = rendered;
    } else if (body['action'] === 'read') {
      const uri = String(body['uri']);
      const file = rendered.files.find((candidate) => uri.endsWith(`/${candidate.path}`));
      if (file === undefined) {
        return {
          ok: false,
          status: 200,
          statusText: 'OK',
          text: async () =>
            JSON.stringify({ ok: false, error: { code: 'SKILL_NOT_FOUND', message: 'missing' } }),
        };
      }
      result = {
        uri,
        name: rendered.name,
        path: file.path,
        content: file.content,
        bytes: file.bytes,
        sha256: file.sha256,
        digest: rendered.digest,
        resources: rendered.resources,
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({ ok: true, result }),
    };
  };
  const server = createDirijenMcpServer({
    env: {
      DIRIJEN_SESSION_ID: 'ses_1',
      DIRIJEN_STATE_DIR: '/tmp/state',
      DIRIJEN_MCP_BRIDGE_URL: 'http://127.0.0.1:43123',
      DIRIJEN_MCP_TOKEN: 'synthetic-test-token',
    },
    fetch: fetchFake,
  });
  const list = await server.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} }),
  );
  assert.ok(list);
  const skills = (list['result'] as { skills: Array<{ uri: string; resources: unknown }> }).skills;
  assert.equal(skills.length, 1);
  assert.equal(skills[0]?.uri, 'skill://dirijen/dirijen-agent/SKILL.md');
  assert.ok(Array.isArray(skills[0]?.resources));

  const read = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: 'skill://dirijen/dirijen-agent/SKILL.md' },
    }),
  );
  assert.ok(read);
  const body = read['result'] as { contents: Array<{ text: string }> };
  assert.equal(body.contents[0]?.text, AGENT_SKILL.skillFile.content);

  assert.ok(requests.every((request) => request.url.endsWith('/v1/skills')));
  assert.ok(
    requests.every((request) => request.init.headers['authorization'] === 'Bearer synthetic-test-token'),
  );
  const actions = requests.map((request) => request.body['action']);
  assert.ok(actions.includes('list'));
  assert.ok(actions.includes('get'));
  assert.ok(actions.includes('read'));
  const first = requests[0]?.body['context'] as Record<string, unknown>;
  assert.equal(first['sessionId'], 'ses_1');
  assert.equal(first['toolSurface'], 'mcp');
});

test('bridge SKILL_NOT_FOUND maps to -32602 and agent_guide forwards role', async () => {
  const server = createDirijenMcpServer({
    env: {
      DIRIJEN_SESSION_ID: 'ses_1',
      DIRIJEN_STATE_DIR: '/tmp/state',
      DIRIJEN_MCP_BRIDGE_URL: 'http://127.0.0.1:49999',
      DIRIJEN_MCP_TOKEN: 'synthetic-test-token',
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () =>
        JSON.stringify({ ok: false, error: { code: 'SKILL_NOT_FOUND', message: 'missing skill' } }),
    }),
  });
  const missingGet = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'skills/get',
      params: { uri: 'skill://dirijen/dirijen-unknown/SKILL.md' },
    }),
  );
  assert.equal((missingGet?.['error'] as { code: number } | undefined)?.code, -32602);

  const guideServer = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    skillRegistry: fixtureRegistry(),
  });
  const guideRes = await guideServer.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'agent_guide',
        arguments: { section: 'recipe', recipe: 'security-audit', role: 'reviewer' },
      },
    }),
  );
  assert.ok(guideRes);
  const guideJson = parseToolText(guideRes).json as { content: string; role: string };
  assert.equal(guideJson.role, 'reviewer');
  assert.ok(guideJson.content.includes('role=reviewer'));
});

test('generic MCP skill APIs expose the bundled dirijen-plugin skill', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_plugin', DIRIJEN_STATE_DIR: '/tmp/state' },
  });
  const list = await server.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} }),
  );
  assert.ok(list);
  const skills = asRecord(list['result'])['skills'] as Array<Record<string, unknown>>;
  assert.ok(skills.some((skill) => asRecord(skill['frontmatter'])['name'] === 'dirijen-plugin'));

  const loaded = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'skill_load', arguments: { name: 'dirijen-plugin' } },
    }),
  );
  assert.ok(loaded);
  const loadedText = parseToolText(loaded);
  assert.equal(loadedText.isError, false);
  assert.equal(asRecord(loadedText.json)['name'], 'dirijen-plugin');

  const read = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'skill://dirijen/dirijen-plugin/SKILL.md' },
    }),
  );
  assert.ok(read);
  const contents = asRecord(read['result'])['contents'] as Array<Record<string, unknown>>;
  assert.match(String(contents[0]?.['text']), /loading it never grants plugin authority/);
});
