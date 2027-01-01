/**
 * On-demand builtin/recipe skill preload: pure renderer/registry/preload
 * pipeline plus runtime prompt/steer/compaction integration.
 *
 * Uses in-memory synthetic assets so tests never depend on bundled skill sync.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nodeFileSystem } from '@dirijen/platform/fs';
import {
  type AgentAdapter,
  type AgentEvent,
  DirijenError,
  type PromptOpts,
  type RunOptions,
  type Session,
  type SessionLaunch,
} from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '../src/runtime.ts';
import {
  createSkillPreloadTracker,
  listRenderedSkills,
  type SessionSkillPreloadSurface,
  type SkillPreloadInput,
  type SkillPreloadResult,
} from '../src/sessions/session/skill-preload.ts';
import {
  buildSkillAsset,
  createSkillAssetLoader,
  createStaticSkillAssetLoader,
  type SkillAsset,
  type SkillAssetLoader,
} from '../src/skills/assets.ts';
import { RECIPE_SKILL_IDS, recipeSkillName, SKILL_NAMES } from '../src/skills/constants.ts';
import { parseSkillFrontmatter } from '../src/skills/frontmatter.ts';
import { createSkillRegistry, parseSkillResourceUri, skillResourceUri } from '../src/skills/registry.ts';
import {
  collectPlaceholderKeys,
  renderSkillAsset,
  requestedSkillNames,
  SKILL_PLACEHOLDER_KEYS,
  type SkillRenderContext,
  selectRecipeId,
} from '../src/skills/render.ts';

function frontmatter(name: string, description: string, triggers: string[], version?: string): string {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    `triggers: ${triggers.join(', ')}`,
    ...(version !== undefined ? [`version: ${version}`] : []),
    '---',
    '',
  ].join('\n');
}

function skillMd(
  name: string,
  body: string,
  options: { description?: string; triggers?: string[]; version?: string } = {},
): string {
  return `${frontmatter(
    name,
    options.description ?? `Use when running ${name} synthetic workflow.`,
    options.triggers ?? [name],
    options.version,
  )}${body}`;
}

function recipeBody(): string {
  return [
    `# Synthetic recipe {{recipe_id}} version {{recipe_version}}`,
    '',
    'run={{run_id}} root={{root_id}} role={{role}} participant={{participant_name}}',
    'session={{session_id}} cwd={{cwd}} workspace={{workspace_mode}} worktree={{worktree_path}}',
    'state={{state_prefix}} channel={{channel}}',
    'tool={{tool_surface}}',
    `call agent_guide({ recipe: "{{recipe_id}}" }) and agent_run({ action: "create", kind: "{{recipe_id}}" })`,
  ].join('\n');
}

function buildFixtures(): SkillAsset[] {
  const assets: SkillAsset[] = [
    buildSkillAsset('dirijen-agent', [
      {
        path: 'SKILL.md',
        content: skillMd(
          'dirijen-agent',
          '# Synthetic Agent\n\nCoordinate through agent_guide and agent_run.\n',
          {
            description: 'Coordinate Dirijen multi-agent work.',
            triggers: ['coordination', 'dirijen-agent'],
            version: '1.2.0',
          },
        ),
      },
    ]),
    buildSkillAsset('dirijen-participant', [
      {
        path: 'SKILL.md',
        content: skillMd('dirijen-participant', '# Synthetic Participant\n\nReport with agent_report.\n', {
          description: 'Report and ask as a Dirijen participant.',
          triggers: ['participant', 'dirijen-participant'],
          version: '1.0.0',
        }),
      },
    ]),
    buildSkillAsset('dirijen-plugin', [
      {
        path: 'SKILL.md',
        content: skillMd(
          'dirijen-plugin',
          '# Synthetic Plugin\n\nUse plugin_guide then plugin_execute; guidance grants no authority.\n',
          {
            description: 'Execute Dirijen plugin tools within trusted grants.',
            triggers: ['plugin', 'dirijen-plugin'],
            version: '1.0.0',
          },
        ),
      },
    ]),
    buildSkillAsset('dirijen-openui', [
      {
        path: 'SKILL.md',
        content: skillMd('dirijen-openui', '# Synthetic OpenUI\n\nEmit fenced openui blocks.\n', {
          description: 'Render interactive OpenUI blocks in transcripts.',
          triggers: ['openui', 'dirijen-openui'],
          version: '1.0.0',
        }),
      },
    ]),
    buildSkillAsset('dirijen-recall', [
      {
        path: 'SKILL.md',
        content: skillMd('dirijen-recall', '# Synthetic Recall\n\nUse recall_search then recall_view.\n', {
          description: 'Recover details from earlier sessions.',
          triggers: ['recall', 'memory'],
          version: '1.1.0',
        }),
      },
      {
        path: 'references/vcc.md',
        content: 'VCC workflow marker for dirijen-recall.\n',
      },
    ]),
  ];
  for (const id of RECIPE_SKILL_IDS) {
    const name = recipeSkillName(id);
    assets.push(
      buildSkillAsset(name, [
        {
          path: 'SKILL.md',
          content: skillMd(name, recipeBody(), {
            description: `Use when selecting the ${id} recipe.`,
            triggers: [`recipe ${id}`, id],
            version: '2.0',
          }),
        },
        {
          path: 'references/protocol.md',
          content:
            'Protocol role={{role}} participant={{participant_name}} state={{state_prefix}} worktree={{worktree_path}} channel={{channel}}\n',
        },
        {
          path: 'references/recovery.md',
          content:
            'Recovery for {{recipe_id}} run={{run_id}} root={{root_id}} cwd={{cwd}} tool={{tool_surface}}\n',
        },
      ]),
    );
  }
  return assets;
}

function sessionOf(id = 'ses_1', cwd = '/workspace'): Session {
  return {
    id,
    adapterId: 'synthetic-skill',
    parentSessionId: null,
    cwd,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}

const baseContext: SkillRenderContext = {
  runId: 'run_1',
  rootId: 'root_1',
  role: 'participant',
  participantName: 'worker_a',
  workspaceMode: 'worktree',
  worktreePath: '/workspace/wt/worker_a',
  statePrefix: 'recipe:run_1',
  channel: 'coord',
};

function frontmatterBlock(content: string): string {
  const end = content.indexOf('\n---\n', 4);
  assert.ok(end >= 0, 'frontmatter block exists');
  return content.slice(0, end + 5);
}

function escapeValue(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

test('skill registry lists skills, enforces skill:// containment, and serves consistent resources', async () => {
  const assets = buildFixtures();
  const loader = createStaticSkillAssetLoader(assets);
  const registry = createSkillRegistry(loader);
  assert.deepEqual([...registry.names], [...SKILL_NAMES]);

  const context: SkillRenderContext = {
    ...baseContext,
    cwd: '/workspace/repo',
    toolSurface: 'mcp',
  };
  const list = await registry.list(context);
  assert.equal(list.length, assets.length);
  assert.deepEqual(new Set(list.map((summary) => summary.name)), new Set(SKILL_NAMES));
  for (const id of RECIPE_SKILL_IDS) {
    const summary = list.find((entry) => entry.name === recipeSkillName(id));
    assert.equal(summary?.kind, 'recipe');
    assert.equal(summary?.recipeId, id);
    assert.equal(summary?.resources, 'dynamic');
    assert.equal(summary?.version, '2.0');
    assert.equal(summary?.description, `Use when selecting the ${id} recipe.`);
    assert.deepEqual(summary?.triggers, [`recipe ${id}`, id]);
  }
  for (const name of ['dirijen-agent', 'dirijen-participant', 'dirijen-recall', 'dirijen-plugin'] as const) {
    const summary = list.find((entry) => entry.name === name);
    assert.equal(summary?.kind, 'builtin');
    assert.equal(summary?.resources, 'static');
  }
  assert.deepEqual(await registry.list(context), list, 'summaries and digests are deterministic');
  assert.deepEqual(await listRenderedSkills(registry, context), list);

  assert.equal(await registry.get('unknown-skill', context), undefined);
  assert.equal(await registry.get('../dirijen-agent', context), undefined);
  const agent = await registry.get('dirijen-agent', context);
  assert.ok(agent);
  assert.equal(agent.resources, 'static');
  assert.equal(agent.kind, 'builtin');
  assert.equal(agent.digest, list.find((entry) => entry.name === 'dirijen-agent')?.digest);

  const recipe = await registry.get('dirijen-recipe-council', context);
  assert.ok(recipe);
  assert.equal(recipe.resources, 'dynamic');
  assert.equal(recipe.version, '2.0');
  assert.equal(recipe.skillFile.content.includes('{{'), false);
  assert.ok(recipe.skillFile.content.includes('run=run_1'));
  assert.ok(recipe.skillFile.content.includes('role=participant'));
  assert.ok(recipe.skillFile.content.includes('tool=MCP tools are available in this session'));
  assert.equal(recipe.digest, list.find((entry) => entry.name === 'dirijen-recipe-council')?.digest);

  const descriptors = await registry.resources('dirijen-recipe-council', context);
  assert.ok(descriptors);
  assert.deepEqual(
    descriptors.map((descriptor) => descriptor.path),
    ['SKILL.md', 'references/protocol.md', 'references/recovery.md'],
  );
  for (const descriptor of descriptors) {
    assert.equal(descriptor.uri, skillResourceUri('dirijen-recipe-council', descriptor.path));
    assert.equal(descriptor.name, 'dirijen-recipe-council');
    assert.equal(descriptor.mimeType, 'text/markdown');
    assert.ok(descriptor.bytes > 0);
    const read = await registry.readResource(descriptor.uri, context);
    assert.ok(read);
    assert.equal(read.uri, descriptor.uri);
    assert.equal(read.name, descriptor.name);
    assert.equal(read.path, descriptor.path);
    assert.equal(read.bytes, descriptor.bytes);
    assert.equal(read.bytes, Buffer.byteLength(read.content, 'utf8'));
    assert.equal(read.sha256, descriptor.sha256);
    assert.equal(read.digest, recipe.digest);
    assert.equal(read.resources, 'dynamic');
    assert.equal(read.version, '2.0');
  }
  const protocolRef = await registry.readResource(
    skillResourceUri('dirijen-recipe-council', 'references/protocol.md'),
    context,
  );
  assert.ok(protocolRef?.content.includes('Protocol role=participant'));
  assert.ok(protocolRef?.content.includes('state=recipe:run_1'));
  const recoveryRef = await registry.readResource(
    skillResourceUri('dirijen-recipe-council', 'references/recovery.md'),
    context,
  );
  assert.ok(recoveryRef?.content.includes('Recovery for council run=run_1'));

  // References stay lazy: injected SKILL.md blocks never include reference bodies.
  const block = registry.renderSkillBlock(recipe);
  assert.ok(block.includes('<dirijen_skill name="dirijen-recipe-council"'));
  assert.ok(block.includes('Trusted product guidance'));
  assert.ok(block.includes('run=run_1'));
  assert.equal(block.includes('Protocol role=participant'), false);
  assert.equal(block.includes('Recovery for council'), false);

  assert.equal(await registry.resources('unknown-skill', context), undefined);
  assert.equal(
    await registry.readResource('skill://dirijen/dirijen-recipe-council/references/missing.md', context),
    undefined,
  );

  const invalidUris = [
    'skill://dirijen/dirijen-agent/../SKILL.md',
    'skill://dirijen/dirijen-agent/../references/recovery.md',
    'skill://dirijen/dirijen-agent/references/%2e%2e/secret.md',
    'skill://dirijen/dirijen-agent/references/%2E%2E%2Fsecret.md',
    'skill://dirijen/dirijen-agent/references\\recovery.md',
    'skill://dirijen/dirijen-agent/SKILL.md?download=1',
    'skill://dirijen/dirijen-agent/SKILL.md#frag',
    'skill://dirijen/dirijen-agent//etc/passwd',
    'skill://dirijen/dirijen-agent/references/../../etc/passwd',
    'skill://dirijen/unknown-skill/SKILL.md',
    'skill://other/dirijen-agent/SKILL.md',
    'skill://dirijen/dirijen-agent/references/',
    'skill://dirijen/dirijen-agent/AGENTS.md',
    'skill://dirijen/dirijen-agent',
    '/etc/passwd',
    'dirijen-agent/SKILL.md',
  ];
  for (const uri of invalidUris) {
    assert.equal(parseSkillResourceUri(uri), null, `rejected URI: ${uri}`);
    assert.equal(await registry.readResource(uri, context), undefined, `no resource for URI: ${uri}`);
  }
  assert.deepEqual(parseSkillResourceUri('skill://dirijen/dirijen-recipe-council/references/recovery.md'), {
    name: 'dirijen-recipe-council',
    path: 'references/recovery.md',
  });
  assert.deepEqual(parseSkillResourceUri(`skill://dirijen/dirijen-agent/SKILL.md`), {
    name: 'dirijen-agent',
    path: 'SKILL.md',
  });
  assert.equal(
    parseSkillResourceUri('skill://dirijen/dirijen-recipe-pair-review/SKILL.md')?.name,
    'dirijen-recipe-pair-review',
  );

  const index = await registry.buildIndexBlock();
  assert.ok(index.includes('<dirijen_skills'));
  for (const name of SKILL_NAMES) {
    assert.ok(index.includes(`name="${name}"`), `index lists ${name}`);
  }
  // One compact line per skill: no digests or repeated trigger text.
  assert.equal(index.split('\n').length, SKILL_NAMES.length + 2);
  assert.equal(/digest=|triggers=|resources=/.test(index), false);
});

test('renderSkillAsset preserves frontmatter, replaces/escapes placeholders, and digests deterministically', () => {
  const assets = buildFixtures();
  const recipe = assets.find((asset) => asset.name === 'dirijen-recipe-council');
  const builtin = assets.find((asset) => asset.name === 'dirijen-recall');
  assert.ok(recipe);
  assert.ok(builtin);
  const recipeSnapshot = JSON.stringify(recipe);
  const builtinSnapshot = JSON.stringify(builtin);

  const context: SkillRenderContext = {
    ...baseContext,
    sessionId: 'ses_9',
    cwd: '/workspace/repo',
    toolSurface: 'mcp',
  };
  const rendered = renderSkillAsset(recipe, context);
  assert.equal(rendered.kind, 'recipe');
  assert.equal(rendered.recipeId, 'council');
  assert.equal(rendered.resources, 'dynamic');
  assert.equal(rendered.version, '2.0');
  assert.equal(rendered.description, recipe.frontmatter.description);
  assert.deepEqual(rendered.triggers, recipe.frontmatter.triggers);
  assert.equal(frontmatterBlock(rendered.skillFile.content), frontmatterBlock(recipe.skillFile.content));
  const parsedFrontmatter = parseSkillFrontmatter(rendered.skillFile.content);
  assert.equal(parsedFrontmatter?.name, 'dirijen-recipe-council');
  assert.equal(parsedFrontmatter?.description, recipe.frontmatter.description);
  assert.equal(rendered.skillFile.content.includes('{{'), false);
  for (const key of SKILL_PLACEHOLDER_KEYS) {
    assert.equal(collectPlaceholderKeys(rendered.skillFile.content).includes(key), false, `resolved ${key}`);
  }
  assert.ok(rendered.skillFile.content.includes('run=run_1'));
  assert.ok(rendered.skillFile.content.includes('root=root_1'));
  assert.ok(rendered.skillFile.content.includes('role=participant'));
  assert.ok(rendered.skillFile.content.includes('participant=worker_a'));
  assert.ok(rendered.skillFile.content.includes('session=ses_9'));
  assert.ok(rendered.skillFile.content.includes('cwd=/workspace/repo'));
  assert.ok(rendered.skillFile.content.includes('workspace=worktree'));
  assert.ok(rendered.skillFile.content.includes('worktree=/workspace/wt/worker_a'));
  assert.ok(rendered.skillFile.content.includes('state=recipe:run_1'));
  assert.ok(rendered.skillFile.content.includes('channel=coord'));
  assert.ok(rendered.skillFile.content.includes('MCP tools are available'));
  assert.equal(rendered.skillFile.bytes, Buffer.byteLength(rendered.skillFile.content, 'utf8'));
  assert.ok(rendered.skillFile.sha256.length === 64);

  const cliRendered = renderSkillAsset(recipe, { ...context, toolSurface: 'cli' });
  assert.ok(cliRendered.skillFile.content.includes('This harness cannot consume MCP tools'));
  assert.ok(cliRendered.skillFile.content.includes('CLI fallback'));
  assert.notEqual(cliRendered.digest, rendered.digest);
  assert.equal(rendered.skillFile.content.includes('This harness cannot consume MCP tools'), false);

  const specialContext: SkillRenderContext = {
    runId: 'run_<1>&x',
    rootId: 'root_>2&',
    role: 'role_<&>',
    participantName: 'p&<>',
    sessionId: 'ses_<&>',
    cwd: '/workspace/<&>',
    workspaceMode: 'mode<&>',
    worktreePath: '/wt/&<>',
    statePrefix: 'prefix<&>',
    channel: 'chan<&>',
    toolSurface: 'mcp',
  };
  const escaped = renderSkillAsset(recipe, specialContext);
  const escapedContent = escaped.skillFile.content;
  assert.ok(escapedContent.includes(escapeValue(specialContext.runId ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.rootId ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.role ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.participantName ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.sessionId ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.cwd ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.workspaceMode ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.worktreePath ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.statePrefix ?? '')));
  assert.ok(escapedContent.includes(escapeValue(specialContext.channel ?? '')));
  assert.equal(escapedContent.includes('<1>&x'), false);
  assert.equal(escapedContent.includes('p&<>'), false);
  assert.equal(escapedContent.includes('<'), false, 'no raw < from escaped live values');
  assert.equal(escapedContent.includes('>'), false, 'no raw > from escaped live values');

  const repeat = renderSkillAsset(recipe, context);
  assert.deepEqual(repeat, rendered, 'same context renders identically');
  const changedRun = renderSkillAsset(recipe, { ...context, runId: 'run_2' });
  assert.notEqual(changedRun.digest, rendered.digest);
  const changedCwd = renderSkillAsset(recipe, { ...context, cwd: '/workspace/other' });
  assert.notEqual(changedCwd.digest, rendered.digest);
  assert.equal(
    changedRun.files.every((file) => file.bytes === Buffer.byteLength(file.content, 'utf8')),
    true,
  );
  assert.equal(changedRun.digest, renderSkillAsset(recipe, { ...context, runId: 'run_2' }).digest);

  const builtinA = renderSkillAsset(builtin, context);
  const builtinB = renderSkillAsset(builtin, { ...context, runId: 'different', cwd: '/elsewhere' });
  assert.equal(builtinA.kind, 'builtin');
  assert.equal(builtinA.resources, 'static');
  assert.equal(builtinA.digest, builtinB.digest, 'builtin digest is stable across contexts');
  assert.equal(builtinA.skillFile.content, builtin.skillFile.content);
  assert.equal(JSON.stringify(recipe), recipeSnapshot, 'render never mutates assets');
  assert.equal(JSON.stringify(builtin), builtinSnapshot, 'render never mutates assets');
});

test('renderSkillAsset rejects unknown placeholders in recipe, reference, and builtin files', () => {
  const badRecipe = buildSkillAsset('dirijen-recipe-council', [
    {
      path: 'SKILL.md',
      content: skillMd('dirijen-recipe-council', 'Bad {{not_a_real_key}} and {{ recipe_id }}'),
    },
  ]);
  assert.throws(
    () => renderSkillAsset(badRecipe, baseContext),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /unknown skill template placeholder '\{\{not_a_real_key\}\}'/.test(error.message),
  );

  const badReference = buildSkillAsset('dirijen-recipe-swarm', [
    { path: 'SKILL.md', content: skillMd('dirijen-recipe-swarm', 'Body {{run_id}}') },
    { path: 'references/recovery.md', content: 'Reference {{mystery_ref_key}}' },
  ]);
  assert.throws(
    () => renderSkillAsset(badReference, baseContext),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /unknown skill template placeholder '\{\{mystery_ref_key\}\}'/.test(error.message),
  );

  const badBuiltin = buildSkillAsset('dirijen-agent', [
    { path: 'SKILL.md', content: skillMd('dirijen-agent', 'Builtin {{bad_builtin_key}}') },
  ]);
  assert.throws(
    () => renderSkillAsset(badBuiltin),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /unknown skill template placeholder '\{\{bad_builtin_key\}\}'/.test(error.message),
  );
});

test('selectRecipeId follows explicit context/meta/runKind/mention/force precedence and requestedSkillNames dedupes', () => {
  assert.equal(
    selectRecipeId({
      text: 'use dirijen-recipe-workflow @spawn: x',
      context: {
        recipe: 'council',
        meta: { recipe: 'swarm' },
        runKind: 'workflow',
        forceSkills: ['dirijen-recipe-pair-review'],
      },
    }),
    'council',
  );
  assert.equal(
    selectRecipeId({
      text: 'use dirijen-recipe-workflow @spawn: x',
      context: { meta: { recipe: 'swarm' }, runKind: 'workflow' },
    }),
    'swarm',
  );
  assert.equal(
    selectRecipeId({ text: 'use dirijen-recipe-council', context: { runKind: 'workflow' } }),
    'workflow',
  );
  assert.equal(
    selectRecipeId({ text: 'use dirijen-recipe-council', context: { meta: { runKind: 'pair-review' } } }),
    'pair-review',
  );
  assert.equal(selectRecipeId({ text: 'use dirijen-recipe-council' }), undefined);
  assert.equal(selectRecipeId({ text: 'recipe: pair-review please' }), undefined);
  assert.equal(selectRecipeId({ text: 'recipe="swarm"' }), undefined);
  assert.equal(selectRecipeId({ text: 'runKind: workflow' }), undefined);
  assert.equal(selectRecipeId({ text: 'kind=map-reduce' }), undefined);
  assert.equal(selectRecipeId({ text: '<dirijen_coordination_mentions> go' }), undefined);
  assert.equal(selectRecipeId({ text: '@spawn: worker' }), undefined);
  assert.equal(selectRecipeId({ text: '@attach: worker' }), undefined);
  assert.equal(
    selectRecipeId({ text: 'plain prompt', context: { forceSkills: ['dirijen-recipe-workflow'] } }),
    'workflow',
  );
  assert.equal(selectRecipeId({ text: 'plain prompt', context: { forceSkills: ['workflow'] } }), 'workflow');
  assert.equal(selectRecipeId({ text: 'plain prompt' }), undefined);
  assert.equal(
    selectRecipeId({
      text: '<dirijen_recipe_mention><recipe id="council" source="builtin" version="1" skill="dirijen-recipe-council" digest="d" phases="setup,closed" /></dirijen_recipe_mention>',
    }),
    'council',
  );
  assert.equal(
    selectRecipeId({ text: '', context: { meta: { recipe: 'dirijen-recipe-map-reduce' } } }),
    'map-reduce',
  );
  assert.equal(
    selectRecipeId({ text: '', context: { meta: { recipe: 'Bad_Slug' }, runKind: 'workflow' } }),
    'workflow',
  );
  for (const id of RECIPE_SKILL_IDS) {
    assert.equal(selectRecipeId({ context: { recipe: id } }), id);
  }

  assert.deepEqual(
    requestedSkillNames('use dirijen-agent, dirijen-plugin, dirijen-recall and dirijen-recipe-council.'),
    ['dirijen-agent', 'dirijen-plugin', 'dirijen-recall', 'dirijen-recipe-council'],
  );
  assert.deepEqual(requestedSkillNames('dirijen-agent dirijen-agent'), ['dirijen-agent']);
  assert.deepEqual(requestedSkillNames('dirijen-recipe-workflow?'), ['dirijen-recipe-workflow']);
  assert.deepEqual(requestedSkillNames('dirijen-other is not a skill'), []);
  assert.deepEqual(requestedSkillNames('nothing requested'), []);
});

async function prepare(
  tracker: ReturnType<typeof createSkillPreloadTracker>,
  session: Session,
  text: string,
  phase: SkillPreloadInput['phase'] = 'prompt',
  extras: { recallInjected?: boolean; opts?: PromptOpts } = {},
): Promise<SkillPreloadResult> {
  return tracker.prepare({
    session,
    text,
    phase,
    ...(extras.recallInjected !== undefined ? { recallInjected: extras.recallInjected } : {}),
    ...(extras.opts !== undefined ? { opts: extras.opts } : {}),
  });
}

test('skill preload tracker injects index once, triggers bodies, tracks digests, and resets', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const registry = createSkillRegistry(loader);
  const session = sessionOf('ses_track');
  let liveRun = 'run_1';
  const surface: SessionSkillPreloadSurface = {
    loader,
    context: baseContext,
    contextFor: () => ({
      ...baseContext,
      runId: liveRun,
      statePrefix: `recipe:${liveRun}`,
    }),
    mcpAvailable: true,
  };
  const tracker = createSkillPreloadTracker({ provider: () => surface });

  const first = await prepare(tracker, session, 'plain hello');
  assert.equal(first.indexInjected, true);
  assert.ok(first.context?.includes('<dirijen_skills'));
  assert.ok(first.context?.includes('name="dirijen-agent"'));
  assert.ok(first.context?.includes('name="dirijen-recipe-map-reduce"'));
  assert.deepEqual(first.injected, []);
  assert.deepEqual(first.digests, {});

  const second = await prepare(tracker, session, 'another plain');
  assert.equal(second.indexInjected, false);
  assert.equal(second.context, undefined);
  assert.deepEqual(second.injected, []);

  const mentions = await prepare(tracker, session, '<dirijen_coordination_mentions> spawn two workers');
  assert.equal(mentions.indexInjected, false);
  assert.deepEqual(mentions.injected, ['dirijen-agent']);
  assert.ok(mentions.context?.includes('<dirijen_skill name="dirijen-agent"'));
  assert.equal(mentions.context?.includes('<dirijen_skill name="dirijen-recipe-council"'), false);

  const renderedContext: SkillRenderContext = {
    ...baseContext,
    runId: 'run_1',
    statePrefix: 'recipe:run_1',
    sessionId: session.id,
    cwd: session.cwd,
    toolSurface: 'mcp',
  };
  const agentDigest = (await registry.get('dirijen-agent', renderedContext))?.digest;
  assert.equal(agentDigest !== undefined, true);
  assert.deepEqual(tracker.injectedDigests(session.id), {
    'dirijen-agent@1.2.0': agentDigest,
  });

  // Same context/digest on a later turn does not re-inject.
  const sameContext = await prepare(tracker, session, 'use dirijen-recipe-council later');
  assert.deepEqual(sameContext.injected, ['dirijen-recipe-council']);
  const recipeDigest = (await registry.get('dirijen-recipe-council', renderedContext))?.digest;
  assert.equal(recipeDigest !== undefined, true);
  assert.equal(tracker.injectedDigests(session.id)['dirijen-recipe-council@2.0'], recipeDigest);
  const sameRecipeDigest = await prepare(tracker, session, 'use dirijen-recipe-council again');
  assert.deepEqual(sameRecipeDigest.injected, []);

  // Changing live run context re-renders and re-injects the recipe digest.
  liveRun = 'run_2';
  const reRendered = await prepare(tracker, session, 'use dirijen-recipe-council on run two');
  assert.deepEqual(reRendered.injected, ['dirijen-recipe-council']);
  assert.ok(reRendered.context?.includes('run=run_2'));
  assert.ok(reRendered.context?.includes('state=recipe:run_2'));
  const runTwoDigest = (
    await registry.get('dirijen-recipe-council', {
      ...renderedContext,
      runId: 'run_2',
      statePrefix: 'recipe:run_2',
    })
  )?.digest;
  assert.equal(runTwoDigest !== undefined, true);
  assert.notEqual(runTwoDigest, recipeDigest);
  assert.equal(tracker.injectedDigests(session.id)['dirijen-recipe-council@2.0'], runTwoDigest);

  const sameRunTwo = await prepare(tracker, session, 'use dirijen-recipe-council again');
  assert.deepEqual(sameRunTwo.injected, []);

  tracker.reset(session.id);
  assert.deepEqual(tracker.injectedDigests(session.id), {});
  const afterReset = await prepare(tracker, session, 'plain after reset');
  assert.equal(afterReset.indexInjected, true);
  assert.ok(afterReset.context?.includes('<dirijen_skills'));

  const other = sessionOf('ses_other');
  const otherFirst = await prepare(tracker, other, 'other session plain');
  assert.equal(otherFirst.indexInjected, true);
  tracker.clear();
  assert.deepEqual(tracker.injectedDigests(session.id), {});
  assert.deepEqual(tracker.injectedDigests(other.id), {});
  const otherAgain = await prepare(tracker, other, 'other again');
  assert.equal(otherAgain.indexInjected, true);
});

test('skill preload tracker re-injects changed live context for identical prompt text', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const session = sessionOf('ses_same_prompt');
  let liveRun = 'run_1';
  const tracker = createSkillPreloadTracker({
    provider: () => ({
      loader,
      context: baseContext,
      contextFor: () => ({
        ...baseContext,
        runId: liveRun,
        statePrefix: `recipe:${liveRun}`,
      }),
      mcpAvailable: true,
    }),
  });
  const promptText = 'use dirijen-recipe-council on the same prompt text';
  const first = await prepare(tracker, session, promptText);
  assert.equal(first.indexInjected, true);
  assert.ok(first.injected.includes('dirijen-recipe-council'));
  assert.ok(first.context?.includes('run=run_1'));

  liveRun = 'run_2';
  const second = await prepare(tracker, session, promptText);
  assert.ok(second.injected.includes('dirijen-recipe-council'));
  assert.ok(second.context?.includes('run=run_2'));
  assert.ok(second.context?.includes('state=recipe:run_2'));
});

test('skill preload tracker triggers dispatch, coordinator role, recall tags/flag, requested names, and CLI fallback', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());

  const dispatchTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: { role: 'participant' }, mcpAvailable: true }),
  });
  const dispatch = await prepare(dispatchTracker, sessionOf('ses_dispatch'), '[Dirijen Agent] handle this');
  assert.deepEqual(dispatch.injected, ['dirijen-agent']);
  assert.ok(dispatch.context?.includes('<dirijen_skill name="dirijen-agent"'));

  const coordinatorTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: { role: 'coordinator' }, mcpAvailable: true }),
  });
  const coordinator = await prepare(coordinatorTracker, sessionOf('ses_coord'), 'plain work');
  assert.deepEqual(coordinator.injected, ['dirijen-agent']);

  const forcedTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: { role: 'participant' }, forceSkills: ['dirijen-agent'] }),
  });
  const forced = await prepare(forcedTracker, sessionOf('ses_forced'), 'plain work');
  assert.deepEqual(forced.injected, ['dirijen-agent']);

  const recallFlagTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: { role: 'participant' }, mcpAvailable: true }),
  });
  const recallFlag = await prepare(recallFlagTracker, sessionOf('ses_recall_flag'), 'plain', 'prompt', {
    recallInjected: true,
  });
  assert.deepEqual(recallFlag.injected, []);
  assert.equal(recallFlag.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const recallTag = await prepare(
    recallFlagTracker,
    sessionOf('ses_recall_tag'),
    '<dirijen_recalled_sessions session="ses_0">',
  );
  assert.deepEqual(recallTag.injected, []);

  const recallInstructions = await prepare(
    recallFlagTracker,
    sessionOf('ses_recall_instructions'),
    '<recall_instructions>check</recall_instructions>',
  );
  assert.deepEqual(recallInstructions.injected, []);

  const requestedTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true }),
  });
  const requested = await prepare(
    requestedTracker,
    sessionOf('ses_requested'),
    'load dirijen-agent and dirijen-recipe-council',
  );
  assert.deepEqual(requested.injected, ['dirijen-agent', 'dirijen-recipe-council']);
  assert.ok(requested.context?.includes('run=run_1'));
  assert.equal(requested.context?.includes('{{'), false);

  const recipeAttr = await prepare(
    createSkillPreloadTracker({
      provider: () => ({ loader, context: baseContext, mcpAvailable: true }),
    }),
    sessionOf('ses_attr'),
    'recipe: swarm and kind: workflow',
  );
  assert.deepEqual(recipeAttr.injected, []);
  assert.equal(recipeAttr.context?.includes('<dirijen_skill name="dirijen-recipe'), false);

  // Parsed recipe mention blocks trigger the referenced recipe skill.
  const mentionBlock = [
    '<dirijen_recipe_mention note="recipe">',
    '  <recipe id="council" source="builtin" version="2.0" skill="dirijen-recipe-council" digest="abc" phases="setup,closed" />',
    '</dirijen_recipe_mention>',
  ].join('\n');
  const mentionRecipe = await prepare(
    createSkillPreloadTracker({
      provider: () => ({ loader, context: baseContext, mcpAvailable: true }),
    }),
    sessionOf('ses_recipe_mention'),
    mentionBlock,
  );
  assert.deepEqual(mentionRecipe.injected, ['dirijen-recipe-council']);
  assert.ok(mentionRecipe.context?.includes('Synthetic recipe council version 2.0'));
  assert.equal(mentionRecipe.context?.includes('{{'), false);

  // Forced recipe skill through surface forceSkills (and selectRecipeId).
  const forcedRecipe = await prepare(
    createSkillPreloadTracker({
      provider: () => ({ loader, context: baseContext, forceSkills: ['dirijen-recipe-pair-review'] }),
    }),
    sessionOf('ses_forced_recipe'),
    'plain',
  );
  assert.deepEqual(forcedRecipe.injected, ['dirijen-recipe-pair-review']);

  const cliTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: false }),
  });
  const cli = await prepare(cliTracker, sessionOf('ses_cli'), 'use dirijen-recipe-council');
  assert.deepEqual(cli.injected, ['dirijen-recipe-council']);
  assert.ok(cli.context?.includes('This harness cannot consume MCP tools'));
  assert.ok(cli.context?.includes('CLI fallback'));
  assert.equal(cli.context?.includes('MCP tools are available in this session'), false);

  const steerTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true }),
  });
  const steer = await prepare(steerTracker, sessionOf('ses_steer_unit'), 'dirijen-recall', 'steer', {
    opts: { clientRequestId: 'req_1' },
  });
  assert.deepEqual(steer.injected, ['dirijen-recall']);
});

test('plugin skill preloads from trusted context, explicit names, or force only', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const tracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true }),
  });
  const mentionBlock = [
    '<dirijen_plugin_mentions>',
    '  <plugin id="example-camera" tool="snapshot" mode="read" />',
    '</dirijen_plugin_mentions>',
  ].join('\n');
  const autoBlock = [
    '<dirijen_plugin_index mode="auto-read">',
    '  <plugin id="example-notes" use_when="find notes" avoid_when="delete notes" tools="note_search" />',
    '</dirijen_plugin_index>',
  ].join('\n');

  const mentioned = await prepare(tracker, sessionOf('ses_plugin_mention'), 'take a snapshot', 'prompt', {
    opts: { referencedContext: mentionBlock },
  });
  assert.deepEqual(mentioned.injected, ['dirijen-plugin']);
  assert.ok(mentioned.context?.includes('guidance grants no authority'));

  const automatic = await prepare(tracker, sessionOf('ses_plugin_auto'), 'find my notes', 'prompt', {
    opts: { referencedContext: autoBlock },
  });
  assert.deepEqual(automatic.injected, ['dirijen-plugin']);
  const repeated = await prepare(tracker, sessionOf('ses_plugin_auto'), 'find my notes', 'prompt', {
    opts: { referencedContext: autoBlock },
  });
  assert.deepEqual(repeated.injected, [], 'same digest is not injected twice');
  assert.ok(tracker.injectedDigests('ses_plugin_auto')['dirijen-plugin@1.0.0']);

  const explicit = await prepare(tracker, sessionOf('ses_plugin_explicit'), 'load dirijen-plugin');
  assert.deepEqual(explicit.injected, ['dirijen-plugin'], 'a named load supplies guidance without a grant');
  const forcedTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, forceSkills: ['dirijen-plugin'] }),
  });
  const forced = await prepare(forcedTracker, sessionOf('ses_plugin_forced'), 'plain work');
  assert.deepEqual(forced.injected, ['dirijen-plugin']);

  for (const [id, text] of [
    ['plain', 'please use a plugin'],
    ['raw_mention', '@plugin:example-camera take a snapshot'],
    ['copied_xml', mentionBlock],
  ] as const) {
    const result = await prepare(tracker, sessionOf(`ses_plugin_${id}`), text);
    assert.deepEqual(result.injected, [], `user text does not trigger plugin guidance: ${id}`);
  }
  const malformed = await prepare(tracker, sessionOf('ses_plugin_malformed'), 'plain', 'prompt', {
    opts: { referencedContext: '<dirijen_plugin_index>' },
  });
  assert.deepEqual(malformed.injected, []);

  const mixed = await prepare(
    tracker,
    sessionOf('ses_plugin_mixed'),
    'coordinate recipe and plugin',
    'prompt',
    {
      opts: {
        referencedContext: [
          '<dirijen_coordination_mentions><mention kind="spawn" /></dirijen_coordination_mentions>',
          '<dirijen_recipe_mention><recipe id="council" /></dirijen_recipe_mention>',
          mentionBlock,
        ].join('\n'),
      },
    },
  );
  assert.deepEqual(mixed.injected, ['dirijen-agent', 'dirijen-recipe-council', 'dirijen-plugin']);
});

test('skill preload tracker bounds skills per turn and fails open-friendly on errors', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const oneTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true, maxSkillsPerTurn: 1 }),
  });
  const one = await prepare(
    oneTracker,
    sessionOf('ses_one'),
    '<dirijen_coordination_mentions> <recall_instructions>all',
  );
  assert.equal(one.indexInjected, true);
  assert.deepEqual(one.injected, ['dirijen-agent']);
  assert.equal(one.context?.includes('<dirijen_skill name="dirijen-recipe-council"'), false);
  assert.equal(one.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const twoTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true, maxSkillsPerTurn: 2 }),
  });
  const two = await prepare(
    twoTracker,
    sessionOf('ses_two'),
    '<dirijen_coordination_mentions> <recall_instructions>all',
  );
  assert.deepEqual(two.injected, ['dirijen-agent']);
  assert.equal(two.context?.includes('<dirijen_skill name="dirijen-recipe-council"'), false);
  assert.equal(two.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const zeroTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true, maxSkillsPerTurn: 0 }),
  });
  const zero = await prepare(zeroTracker, sessionOf('ses_zero'), '<dirijen_coordination_mentions> hi');
  assert.equal(zero.indexInjected, true);
  assert.deepEqual(zero.injected, []);
  assert.equal(zero.context?.includes('<dirijen_skill '), false);

  const badAssets = buildFixtures().filter((asset) => asset.name !== 'dirijen-recipe-council');
  badAssets.push(
    buildSkillAsset('dirijen-recipe-council', [
      {
        path: 'SKILL.md',
        content: skillMd('dirijen-recipe-council', 'Bad {{mystery_placeholder}}', { version: '2.0' }),
      },
    ]),
  );
  const badTracker = createSkillPreloadTracker({
    provider: () => ({ loader: createStaticSkillAssetLoader(badAssets) }),
  });
  await assert.rejects(
    () => prepare(badTracker, sessionOf('ses_bad_placeholder'), 'plain'),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /unknown skill template placeholder '\{\{mystery_placeholder\}\}'/.test(error.message),
  );

  const missingLoaderTracker = createSkillPreloadTracker({ provider: () => ({}) });
  await assert.rejects(
    () => prepare(missingLoaderTracker, sessionOf('ses_no_loader'), 'plain'),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /requires an injected filesystem or asset loader/.test(error.message),
  );

  const rejectingLoader: SkillAssetLoader = {
    loadAll: () => Promise.reject(new Error('synthetic loader failure')),
    load: () => Promise.reject(new Error('synthetic loader failure')),
  };
  const rejectingTracker = createSkillPreloadTracker({
    provider: () => ({ loader: rejectingLoader }),
  });
  await assert.rejects(
    () => prepare(rejectingTracker, sessionOf('ses_reject_loader'), 'plain'),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      /failed to build skill index: synthetic loader failure/.test(error.message),
  );

  const noProviderTracker = createSkillPreloadTracker();
  const noProvider = await prepare(noProviderTracker, sessionOf('ses_no_provider'), 'plain hello');
  assert.equal(noProvider.context, undefined);
  assert.deepEqual(noProvider, { injected: [], indexInjected: false, digests: {} });
  assert.deepEqual(noProviderTracker.injectedDigests('ses_no_provider'), {});
});

function makeSkillAdapter(options: {
  readonly id: string;
  readonly mcp: boolean;
  readonly launches: SessionLaunch[];
  readonly sends: RunOptions[];
  readonly steers?: string[];
  readonly compact?: boolean;
  readonly onSend?: (turn: RunOptions) => void;
  readonly onSteer?: (text: string) => void;
  readonly sendControl?: (turn: RunOptions) => AsyncIterable<AgentEvent>;
  readonly compactControl?: () => AsyncIterable<AgentEvent>;
}): AgentAdapter {
  return defineAdapter({
    id: options.id,
    name: 'Synthetic Skill Harness',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' as const },
    }),
    capabilities: {
      streaming: true,
      resume: true,
      mcp: options.mcp,
      compact: options.compact ?? false,
    },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none' as const],
      orchestratorConsumerOAuth: 'allowed' as const,
      requiresUnmodifiedBinary: false,
    },
    async *run(turn: RunOptions): AsyncIterable<AgentEvent> {
      options.sends.push(turn);
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      options.launches.push(launch);
      return {
        nativeId: `native-${options.id}`,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          options.sends.push(turn);
          options.onSend?.(turn);
          if (options.sendControl !== undefined) {
            for await (const event of options.sendControl(turn)) yield event;
            return;
          }
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async steer(text: string): Promise<void> {
          options.steers?.push(text);
          options.onSteer?.(text);
        },
        async *compact(): AsyncIterable<AgentEvent> {
          if (options.compactControl !== undefined) {
            for await (const event of options.compactControl()) yield event;
            return;
          }
          yield { type: 'compaction', status: 'started' };
          yield { type: 'compaction', status: 'completed', tokensBefore: 100, tokensAfter: 20 };
        },
        async close() {},
      };
    },
  });
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 4000,
): Promise<void> {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('runtime skill preload injects index + triggered skills, steers, and resets after compaction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-skill-preload-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  const sends: RunOptions[] = [];
  const steers: string[] = [];
  let releaseSteer: (() => void) | undefined;
  const steerGate = new Promise<void>((resolve) => {
    releaseSteer = resolve;
  });
  const adapter = makeSkillAdapter({
    id: 'synthetic-skill',
    mcp: true,
    launches,
    sends,
    steers,
    compact: true,
    onSteer: () => releaseSteer?.(),
    sendControl: async function* (turn) {
      if (turn.prompt.includes('hold-for-steer')) {
        await steerGate;
        yield { type: 'turn.completed', stopReason: 'end_turn' };
        return;
      }
      if (turn.prompt.includes('emit-compaction')) {
        yield { type: 'compaction', status: 'started' };
        yield { type: 'compaction', status: 'completed', tokensBefore: 100, tokensAfter: 20 };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
        return;
      }
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const surface: SessionSkillPreloadSurface = {
    loader,
    context: {
      ...baseContext,
      runId: 'run_live',
      rootId: 'root_live',
      role: 'participant',
      participantName: 'worker_live',
      statePrefix: 'recipe:run_live',
    },
    mcpAvailable: true,
  };
  const providerCalls: string[] = [];
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionSkillPreload: (session) => {
      providerCalls.push(session.id);
      return surface;
    },
  });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-skill',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(session.id, '<dirijen_coordination_mentions> coordinate');
    assert.ok(providerCalls.length > 0 && providerCalls.every((id) => id === session.id));
    assert.equal(sends.length, 1);
    const firstPrompt = sends[0]?.prompt ?? '';
    assert.ok(firstPrompt.includes('<dirijen_skills'));
    assert.ok(firstPrompt.includes('<dirijen_skill name="dirijen-agent"'));
    assert.equal(firstPrompt.includes('<dirijen_skill name="dirijen-recipe-council"'), false);
    assert.ok(firstPrompt.endsWith('<dirijen_coordination_mentions> coordinate'));

    await dirijen.sessions.prompt(session.id, 'plain follow-up');
    assert.equal(sends.length, 2);
    assert.equal(sends[1]?.prompt, 'plain follow-up', 'second plain prompt gets no duplicate index/blocks');

    await dirijen.sessions.prompt(session.id, 'hold-for-steer please', { await: false });
    await waitFor(() => sends.length === 3, 'held send started');
    assert.equal(
      sends[2]?.prompt.includes('<dirijen_skills'),
      false,
      'index is not duplicated on later turns',
    );
    await dirijen.sessions.steer(session.id, 'load dirijen-recall and dirijen-recipe-council', {
      referencedContext: 'steer-ref',
    });
    assert.equal(steers.length, 1);
    const steered = steers[0] ?? '';
    assert.ok(steered.includes('<dirijen_skill name="dirijen-recall"'));
    assert.ok(steered.includes('<dirijen_skill name="dirijen-recipe-council"'));
    assert.ok(steered.includes('run=run_live'));
    assert.equal(steered.includes('<dirijen_skills'), false, 'steer does not duplicate the session index');
    assert.ok(steered.includes('steer-ref'));
    assert.ok(steered.endsWith('load dirijen-recall and dirijen-recipe-council'));
    await waitFor(
      async () => (await dirijen.sessions.get(session.id)).state === 'idle',
      'held turn settles after steer',
    );

    const outcome = await dirijen.sessions.compact(session.id);
    assert.equal(outcome.status, 'completed');
    await dirijen.sessions.prompt(session.id, 'after compact call');
    assert.equal(sends.length, 4);
    assert.ok(sends[3]?.prompt.includes('<dirijen_skills'), 'compact resets index tracking');
    assert.equal(sends[3]?.prompt.includes('<dirijen_skill '), false);

    await dirijen.sessions.prompt(session.id, 'emit-compaction in-turn');
    assert.equal(sends.length, 5);
    assert.equal(sends[4]?.prompt.includes('<dirijen_skills'), false);
    await waitFor(
      async () => (await dirijen.sessions.get(session.id)).state === 'idle',
      'compaction turn settles',
    );
    await dirijen.sessions.prompt(session.id, 'after in-turn compaction');
    assert.equal(sends.length, 6);
    assert.ok(
      sends[5]?.prompt.includes('<dirijen_skills'),
      'in-turn compaction completion resets index tracking',
    );

    await dirijen.sessions.close(session.id);
    assert.equal(launches.length, 1, 'warm handle reused across turns');
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('runtime skill preload still injects for MCP-unsupported harness with CLI fallback and no host MCP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-skill-cli-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  const sends: RunOptions[] = [];
  const adapter = makeSkillAdapter({
    id: 'synthetic-skill-cli',
    mcp: false,
    launches,
    sends,
  });
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionSkillPreload: () => ({
      loader,
      context: baseContext,
      mcpAvailable: false,
    }),
    sessionMcpServers: () => [
      {
        name: 'dirijen',
        transport: 'stdio',
        command: '/opt/synthetic/bin/dirijen',
        args: ['mcp'],
      },
    ],
  });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-skill-cli',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(session.id, 'use dirijen-recipe-council');
    assert.equal(launches.length, 1);
    assert.equal(launches[0]?.mcpServers, undefined, 'host MCP spec not delivered');
    const prompt = sends[0]?.prompt ?? '';
    assert.ok(prompt.includes('<dirijen_skills'));
    assert.ok(prompt.includes('<dirijen_skill name="dirijen-recipe-council"'));
    assert.ok(prompt.includes('This harness cannot consume MCP tools'));
    assert.ok(prompt.includes('CLI fallback'));
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('runtime skill preload is fail-open when provider/loader throws and is absent without a provider', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-skill-failopen-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  const sends: RunOptions[] = [];
  const adapter = makeSkillAdapter({
    id: 'synthetic-skill-failopen',
    mcp: true,
    launches,
    sends,
  });
  let mode: 'throw-provider' | 'reject-loader' = 'throw-provider';
  const rejectingLoader: SkillAssetLoader = {
    loadAll: () => Promise.reject(new Error('synthetic loader rejected')),
    load: () => Promise.reject(new Error('synthetic loader rejected')),
  };
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionSkillPreload: () => {
      if (mode === 'throw-provider') throw new Error('synthetic provider failure');
      return { loader: rejectingLoader };
    },
  });
  try {
    const first = await dirijen.sessions.create({
      adapterId: 'synthetic-skill-failopen',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const turn = await dirijen.sessions.prompt(first.id, 'plain hello');
    assert.equal(turn.stopReason, 'end_turn');
    assert.equal(sends[0]?.prompt, 'plain hello', 'provider throw falls back to original prompt');

    mode = 'reject-loader';
    const second = await dirijen.sessions.create({
      adapterId: 'synthetic-skill-failopen',
      cwd: join(dir, 'second'),
      onNoAnswer: 'deny',
    });
    const secondTurn = await dirijen.sessions.prompt(second.id, 'second prompt');
    assert.equal(secondTurn.stopReason, 'end_turn');
    assert.equal(sends[1]?.prompt, 'second prompt', 'loader rejection falls back to original prompt');
  } finally {
    await dirijen.close();
  }

  const dir2 = await mkdtemp(join(tmpdir(), 'dirijen-skill-noprovider-'));
  const launches2: SessionLaunch[] = [];
  const sends2: RunOptions[] = [];
  const adapter2 = makeSkillAdapter({
    id: 'synthetic-skill-plain',
    mcp: true,
    launches: launches2,
    sends: sends2,
  });
  const plainRuntime = await createDirijen({
    adapters: [adapter2],
    stateDir: join(dir2, 'state'),
  });
  try {
    const session = await plainRuntime.sessions.create({
      adapterId: 'synthetic-skill-plain',
      cwd: dir2,
      onNoAnswer: 'deny',
    });
    await plainRuntime.sessions.prompt(session.id, 'plain no provider');
    assert.equal(sends2[0]?.prompt, 'plain no provider', 'no provider preserves existing behavior');
  } finally {
    await plainRuntime.close();
    await rm(dir, { recursive: true, force: true });
    await rm(dir2, { recursive: true, force: true });
  }
});

test('skill preload triggers from opts.referencedContext and renders CLI-only index note', async () => {
  const agentSkill = buildSkillAsset('dirijen-agent', [
    {
      path: 'SKILL.md',
      content: '---\nname: dirijen-agent\ndescription: Agent coordination.\n---\n\n# Agent\n',
    },
  ]);
  const orchSkill = buildSkillAsset('dirijen-recipe-council', [
    {
      path: 'SKILL.md',
      content:
        '---\nname: dirijen-recipe-council\ndescription: Orchestrator recipe.\n---\n\n# Orch {{tool_surface}}\n',
    },
  ]);
  const tracker = createSkillPreloadTracker({
    provider: () => ({
      loader: createStaticSkillAssetLoader([agentSkill, orchSkill]),
      mcpAvailable: false,
    }),
  });
  const session = {
    id: 'ses_ref',
    adapterId: 'synthetic-harness',
    cwd: '/workspace',
    state: 'idle',
    generation: 1,
    createdAt: 0,
    updatedAt: 0,
    commands: [],
    pendingAttention: [],
  } as unknown as Session;
  const result = await tracker.prepare({
    session,
    text: 'See delegation mentions.',
    opts: {
      referencedContext:
        '<dirijen_coordination_mentions><mention kind="spawn" role="worker" /></dirijen_coordination_mentions>',
    },
    phase: 'prompt',
  });
  assert.deepEqual(result.injected, ['dirijen-agent']);
  assert.ok(result.context?.includes('MCP is unavailable here'));
});

test('skill preload never injects a blind <dirijen_plugins> block', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const tracker = createSkillPreloadTracker({
    provider: () =>
      ({
        loader,
        mcpAvailable: true,
        activePlugins: async () => [{ id: 'kanban', tools: ['board_get'] }],
      }) as SessionSkillPreloadSurface,
  });
  const first = await prepare(tracker, sessionOf('ses_plugins'), 'hello');
  assert.equal(first.indexInjected, true);
  assert.equal(first.context?.includes('<dirijen_plugins'), false);
  assert.deepEqual(first.injected, []);
});

test('disabledSkills omits skill from registry, index, and preload and resets on disable', async () => {
  const recallOnlyAsset = buildSkillAsset('dirijen-recall', [
    {
      path: 'SKILL.md',
      content: skillMd('dirijen-recall', '# Recall\n\nRecall details.\n', {
        description: 'Recall past sessions.',
        triggers: ['recall'],
        version: '1.0.0',
      }),
    },
  ]);
  const loader = createStaticSkillAssetLoader([...buildFixtures(), recallOnlyAsset]);
  const registry = createSkillRegistry(loader);
  const disabledCtx: SkillRenderContext = { disabledSkills: ['dirijen-recall'] };

  const listEnabled = await registry.list({});
  const listDisabled = await registry.list(disabledCtx);
  assert.ok(listEnabled.some((s) => s.name === 'dirijen-recall'));
  assert.ok(!listDisabled.some((s) => s.name === 'dirijen-recall'));
  assert.equal(await registry.get('dirijen-recall', disabledCtx), undefined);
  assert.equal(await registry.resources('dirijen-recall', disabledCtx), undefined);
  assert.equal(await registry.readResource(skillResourceUri('dirijen-recall'), disabledCtx), undefined);
  assert.ok((await registry.buildIndexBlock({})).includes('dirijen-recall'));
  assert.ok(!(await registry.buildIndexBlock(disabledCtx)).includes('dirijen-recall'));

  let recallDisabled = true;
  const tracker = createSkillPreloadTracker({
    provider: () => ({
      loader,
      mcpAvailable: true,
      contextFor: () => (recallDisabled ? { disabledSkills: ['dirijen-recall'] } : {}),
    }),
  });
  const session = sessionOf('ses_toggle');

  // OFF: omitted from Turn 1 index and explicit mention does not preload.
  const t1 = await prepare(tracker, session, 'please use dirijen-recall');
  assert.equal(t1.indexInjected, true);
  assert.ok(!t1.context?.includes('dirijen-recall'));
  assert.deepEqual(t1.injected, []);

  // OFF -> ON: digest changes so index re-injects and body loads.
  recallDisabled = false;
  const t2 = await prepare(tracker, session, 'please use dirijen-recall');
  assert.equal(t2.indexInjected, true);
  assert.ok(t2.context?.includes('name="dirijen-recall"'));
  assert.deepEqual(t2.injected, ['dirijen-recall']);
  assert.ok('dirijen-recall@1.0.0' in tracker.injectedDigests(session.id));

  // ON -> OFF: digest drops skill and injected tracking for it is cleared.
  recallDisabled = true;
  const t3 = await prepare(tracker, session, 'please use dirijen-recall');
  assert.equal(t3.indexInjected, true);
  assert.ok(!t3.context?.includes('dirijen-recall'));
  assert.deepEqual(t3.injected, []);
  assert.ok(!('dirijen-recall@1.0.0' in tracker.injectedDigests(session.id)));

  // OFF -> ON again: re-injects cleanly because disabling cleared injected state.
  recallDisabled = false;
  const t4 = await prepare(tracker, session, 'please use dirijen-recall');
  assert.equal(t4.indexInjected, true);
  assert.deepEqual(t4.injected, ['dirijen-recall']);
});

test('recall never auto-preloads, while explicit requests still load it', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  const tracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: { role: 'participant' }, mcpAvailable: true }),
  });
  const flag = await prepare(tracker, sessionOf('ses_no_recall_flag'), 'plain mention', 'prompt', {
    recallInjected: true,
  });
  assert.deepEqual(flag.injected, []);
  assert.equal(flag.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const recalled = await prepare(
    tracker,
    sessionOf('ses_no_recall_tag'),
    '<dirijen_recalled_sessions><session id="ses_0">body</session></dirijen_recalled_sessions>',
  );
  assert.deepEqual(recalled.injected, []);
  assert.equal(recalled.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const instructions = await prepare(
    tracker,
    sessionOf('ses_no_recall_instructions'),
    '<recall_instructions scope="cwd">check</recall_instructions>',
  );
  assert.deepEqual(instructions.injected, []);
  assert.equal(instructions.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const explicit = await prepare(tracker, sessionOf('ses_explicit_recall'), 'please load dirijen-recall');
  assert.deepEqual(explicit.injected, ['dirijen-recall']);
  assert.ok(explicit.context?.includes('<dirijen_skill name="dirijen-recall"'));
});

test('builtin skill index stays ultra-slim in MCP and CLI modes', async () => {
  const registry = createSkillRegistry(createSkillAssetLoader({ fs: nodeFileSystem }));
  const mcpIndex = await registry.buildIndexBlock({ toolSurface: 'mcp' });
  const cliIndex = await registry.buildIndexBlock({ toolSurface: 'cli' });
  assert.ok(mcpIndex.includes('<dirijen_skills note="Call skill_load({name}) when needed.">'));
  assert.ok(cliIndex.includes('MCP is unavailable here'));
  assert.ok(mcpIndex.length <= 750, `MCP index too large: ${mcpIndex.length}`);
  assert.ok(cliIndex.length <= 750, `CLI index too large: ${cliIndex.length}`);
  for (const name of SKILL_NAMES) {
    assert.ok(mcpIndex.includes(`name="${name}"`), `index lists ${name}`);
  }
  assert.equal(mcpIndex.includes('Use when'), false);
});
