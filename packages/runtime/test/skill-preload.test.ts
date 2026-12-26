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
  buildActivePluginsBlock,
  createSkillPreloadTracker,
  listRenderedSkills,
  type SessionSkillPreloadSurface,
  type SkillPreloadInput,
  type SkillPreloadResult,
} from '../src/sessions/session/skill-preload.ts';
import {
  buildSkillAsset,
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
  for (const name of ['dirijen-agent', 'dirijen-recall'] as const) {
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

  const recipe = await registry.get('dirijen-recipe-orchestrator', context);
  assert.ok(recipe);
  assert.equal(recipe.resources, 'dynamic');
  assert.equal(recipe.version, '2.0');
  assert.equal(recipe.skillFile.content.includes('{{'), false);
  assert.ok(recipe.skillFile.content.includes('run=run_1'));
  assert.ok(recipe.skillFile.content.includes('role=participant'));
  assert.ok(recipe.skillFile.content.includes('tool=MCP tools are available in this session'));
  assert.equal(recipe.digest, list.find((entry) => entry.name === 'dirijen-recipe-orchestrator')?.digest);

  const descriptors = await registry.resources('dirijen-recipe-orchestrator', context);
  assert.ok(descriptors);
  assert.deepEqual(
    descriptors.map((descriptor) => descriptor.path),
    ['SKILL.md', 'references/protocol.md', 'references/recovery.md'],
  );
  for (const descriptor of descriptors) {
    assert.equal(descriptor.uri, skillResourceUri('dirijen-recipe-orchestrator', descriptor.path));
    assert.equal(descriptor.name, 'dirijen-recipe-orchestrator');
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
    skillResourceUri('dirijen-recipe-orchestrator', 'references/protocol.md'),
    context,
  );
  assert.ok(protocolRef?.content.includes('Protocol role=participant'));
  assert.ok(protocolRef?.content.includes('state=recipe:run_1'));
  const recoveryRef = await registry.readResource(
    skillResourceUri('dirijen-recipe-orchestrator', 'references/recovery.md'),
    context,
  );
  assert.ok(recoveryRef?.content.includes('Recovery for orchestrator run=run_1'));

  // References stay lazy: injected SKILL.md blocks never include reference bodies.
  const block = registry.renderSkillBlock(recipe);
  assert.ok(block.includes('<dirijen_skill name="dirijen-recipe-orchestrator"'));
  assert.ok(block.includes('Trusted product guidance'));
  assert.ok(block.includes('run=run_1'));
  assert.equal(block.includes('Protocol role=participant'), false);
  assert.equal(block.includes('Recovery for orchestrator'), false);

  assert.equal(await registry.resources('unknown-skill', context), undefined);
  assert.equal(
    await registry.readResource('skill://dirijen/dirijen-recipe-orchestrator/references/missing.md', context),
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
  assert.deepEqual(
    parseSkillResourceUri('skill://dirijen/dirijen-recipe-orchestrator/references/recovery.md'),
    { name: 'dirijen-recipe-orchestrator', path: 'references/recovery.md' },
  );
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
  assert.ok(index.includes('resources="static"'));
  assert.ok(index.includes('resources="dynamic"'));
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

test('selectRecipeId follows context/meta/runKind/prompt/mention/force precedence and requestedSkillNames dedupes', () => {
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
  assert.equal(selectRecipeId({ text: 'use dirijen-recipe-council' }), 'council');
  assert.equal(selectRecipeId({ text: 'recipe: pair-review please' }), 'pair-review');
  assert.equal(selectRecipeId({ text: 'recipe="swarm"' }), 'swarm');
  assert.equal(selectRecipeId({ text: 'runKind: workflow' }), 'workflow');
  assert.equal(selectRecipeId({ text: 'kind=map-reduce' }), 'map-reduce');
  assert.equal(selectRecipeId({ text: '<dirijen_coordination_mentions> go' }), 'orchestrator');
  assert.equal(selectRecipeId({ text: '@spawn: worker' }), 'orchestrator');
  assert.equal(selectRecipeId({ text: '@attach: worker' }), 'orchestrator');
  assert.equal(
    selectRecipeId({ text: 'plain prompt', context: { forceSkills: ['dirijen-recipe-swarm'] } }),
    'swarm',
  );
  assert.equal(selectRecipeId({ text: 'plain prompt', context: { forceSkills: ['swarm'] } }), 'swarm');
  assert.equal(selectRecipeId({ text: 'plain prompt' }), undefined);
  assert.equal(
    selectRecipeId({ text: '', context: { meta: { recipe: 'dirijen-recipe-map-reduce' } } }),
    'map-reduce',
  );
  assert.equal(
    selectRecipeId({ text: '', context: { meta: { recipe: 'not-a-recipe' }, runKind: 'workflow' } }),
    'workflow',
  );
  for (const id of RECIPE_SKILL_IDS) {
    assert.equal(selectRecipeId({ context: { recipe: id } }), id);
  }

  assert.deepEqual(
    requestedSkillNames('use dirijen-agent, dirijen-recall and dirijen-recipe-orchestrator.'),
    ['dirijen-agent', 'dirijen-recall', 'dirijen-recipe-orchestrator'],
  );
  assert.deepEqual(requestedSkillNames('dirijen-agent dirijen-agent'), ['dirijen-agent']);
  assert.deepEqual(requestedSkillNames('dirijen-recipe-swarm?'), ['dirijen-recipe-swarm']);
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
  assert.deepEqual(mentions.injected, ['dirijen-agent', 'dirijen-recipe-orchestrator']);
  assert.ok(mentions.context?.includes('<dirijen_skill name="dirijen-agent"'));
  assert.ok(mentions.context?.includes('<dirijen_skill name="dirijen-recipe-orchestrator"'));
  assert.ok(mentions.context?.includes('run=run_1'));
  assert.ok(mentions.context?.includes('root=root_1'));
  assert.ok(mentions.context?.includes('role=participant'));
  assert.ok(mentions.context?.includes('worktree=/workspace/wt/worker_a'));
  assert.ok(mentions.context?.includes('MCP tools are available'));

  const renderedContext: SkillRenderContext = {
    ...baseContext,
    runId: 'run_1',
    statePrefix: 'recipe:run_1',
    sessionId: session.id,
    cwd: session.cwd,
    toolSurface: 'mcp',
  };
  const agentDigest = (await registry.get('dirijen-agent', renderedContext))?.digest;
  const recipeDigest = (await registry.get('dirijen-recipe-orchestrator', renderedContext))?.digest;
  assert.equal(agentDigest !== undefined, true);
  assert.equal(recipeDigest !== undefined, true);
  assert.deepEqual(tracker.injectedDigests(session.id), {
    'dirijen-agent@1.2.0': agentDigest,
    'dirijen-recipe-orchestrator@2.0': recipeDigest,
  });

  // Same context/digest on a later turn does not re-inject.
  const sameContext = await prepare(tracker, session, 'use dirijen-recipe-orchestrator later');
  assert.deepEqual(sameContext.injected, []);

  // Changing live run context re-renders and re-injects the recipe digest.
  liveRun = 'run_2';
  const reRendered = await prepare(tracker, session, 'use dirijen-recipe-orchestrator on run two');
  assert.deepEqual(reRendered.injected, ['dirijen-recipe-orchestrator']);
  assert.ok(reRendered.context?.includes('run=run_2'));
  assert.ok(reRendered.context?.includes('state=recipe:run_2'));
  const runTwoDigest = (
    await registry.get('dirijen-recipe-orchestrator', {
      ...renderedContext,
      runId: 'run_2',
      statePrefix: 'recipe:run_2',
    })
  )?.digest;
  assert.equal(runTwoDigest !== undefined, true);
  assert.notEqual(runTwoDigest, recipeDigest);
  assert.equal(tracker.injectedDigests(session.id)['dirijen-recipe-orchestrator@2.0'], runTwoDigest);

  const sameRunTwo = await prepare(tracker, session, 'use dirijen-recipe-orchestrator again');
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
  assert.deepEqual(recallFlag.injected, ['dirijen-recall']);
  assert.ok(recallFlag.context?.includes('<dirijen_skill name="dirijen-recall"'));

  const recallTag = await prepare(
    recallFlagTracker,
    sessionOf('ses_recall_tag'),
    '<dirijen_recalled_sessions session="ses_0">',
  );
  assert.deepEqual(recallTag.injected, ['dirijen-recall']);

  const recallInstructions = await prepare(
    recallFlagTracker,
    sessionOf('ses_recall_instructions'),
    '<recall_instructions>check</recall_instructions>',
  );
  assert.deepEqual(recallInstructions.injected, ['dirijen-recall']);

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
    'recipe: swarm',
  );
  assert.deepEqual(recipeAttr.injected, ['dirijen-recipe-swarm']);
  assert.ok(recipeAttr.context?.includes('Synthetic recipe swarm version 2.0'));
  assert.equal(recipeAttr.context?.includes('{{'), false);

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
  assert.equal(one.context?.includes('<dirijen_skill name="dirijen-recipe-orchestrator"'), false);
  assert.equal(one.context?.includes('<dirijen_skill name="dirijen-recall"'), false);

  const twoTracker = createSkillPreloadTracker({
    provider: () => ({ loader, context: baseContext, mcpAvailable: true, maxSkillsPerTurn: 2 }),
  });
  const two = await prepare(
    twoTracker,
    sessionOf('ses_two'),
    '<dirijen_coordination_mentions> <recall_instructions>all',
  );
  assert.deepEqual(two.injected, ['dirijen-agent', 'dirijen-recipe-orchestrator']);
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
    assert.ok(firstPrompt.includes('<dirijen_skill name="dirijen-recipe-orchestrator"'));
    assert.ok(firstPrompt.includes('run=run_live'));
    assert.ok(firstPrompt.includes('root=root_live'));
    assert.ok(firstPrompt.includes('participant=worker_live'));
    assert.ok(firstPrompt.includes('MCP tools are available'));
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
    await dirijen.sessions.prompt(session.id, 'use dirijen-recipe-orchestrator');
    assert.equal(launches.length, 1);
    assert.equal(launches[0]?.mcpServers, undefined, 'host MCP spec not delivered');
    const prompt = sends[0]?.prompt ?? '';
    assert.ok(prompt.includes('<dirijen_skills'));
    assert.ok(prompt.includes('<dirijen_skill name="dirijen-recipe-orchestrator"'));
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
  const orchSkill = buildSkillAsset('dirijen-recipe-orchestrator', [
    {
      path: 'SKILL.md',
      content:
        '---\nname: dirijen-recipe-orchestrator\ndescription: Orchestrator recipe.\n---\n\n# Orch {{tool_surface}}\n',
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
    adapterId: 'synthetic-pi',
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
  assert.ok(result.injected.includes('dirijen-agent'));
  assert.ok(result.injected.includes('dirijen-recipe-orchestrator'));
  assert.ok(result.context?.includes('CLI fallback mode; MCP is unavailable on this harness'));
});

test('skill preload tracker injects digest-deduped <dirijen_plugins> block and updates on change', async () => {
  const loader = createStaticSkillAssetLoader(buildFixtures());
  let currentPlugins = [
    {
      id: 'kanban',
      displayName: 'Kanban Board',
      summary: 'Global task board shared between human and agents.',
      tools: ['board_get', 'task_create'],
      stateScopes: ['global'],
    },
  ];
  let shouldThrow = false;
  const tracker = createSkillPreloadTracker({
    provider: () => ({
      loader,
      mcpAvailable: true,
      activePlugins: async () => {
        if (shouldThrow) throw new Error('plugin guide failed');
        return currentPlugins;
      },
    }),
  });
  const session = sessionOf('ses_plugins');

  const first = await prepare(tracker, session, 'hello');
  assert.equal(first.indexInjected, true);
  assert.equal(first.pluginsIndexInjected, true);
  assert.ok(first.context?.includes('<dirijen_plugins'));
  assert.ok(first.context?.includes('id="kanban"'));
  assert.ok(first.context?.includes('tools="board_get, task_create"'));

  // Same active plugins -> no re-injection.
  const second = await prepare(tracker, session, 'still hello');
  assert.equal(second.pluginsIndexInjected, undefined);
  assert.equal(second.context, undefined);

  // Mid-session change -> re-inject updated <dirijen_plugins>.
  currentPlugins = [
    ...currentPlugins,
    {
      id: 'notes',
      displayName: 'Notes',
      summary: 'Shared scratchpad.',
      tools: ['note_get'],
      stateScopes: ['global', 'session'],
    },
  ];
  const third = await prepare(tracker, session, 'added plugin');
  assert.equal(third.pluginsIndexInjected, true);
  assert.ok(third.context?.includes('id="kanban"'));
  assert.ok(third.context?.includes('id="notes"'));

  // Failing activePlugins resolver fails soft without dropping prompt.
  shouldThrow = true;
  const fourth = await prepare(tracker, session, 'plugin error');
  assert.equal(fourth.pluginsIndexInjected, undefined);
  assert.equal(fourth.context, undefined);

  // Reset clears digest so next turn re-injects.
  shouldThrow = false;
  tracker.reset(session.id);
  const fifth = await prepare(tracker, session, 'after reset');
  assert.equal(fifth.pluginsIndexInjected, true);
  assert.ok(fifth.context?.includes('<dirijen_plugins'));

  // Empty plugin list produces null block.
  assert.equal(buildActivePluginsBlock([]), null);
  const cliBlock = buildActivePluginsBlock(currentPlugins, false);
  assert.ok(cliBlock?.includes('MCP tools are unavailable on this harness'));
});
