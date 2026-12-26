/**
 * Dynamic recipe skill system: deterministic rendering across all recipe ids,
 * registry manifests/digests, lazy references, and selection rules.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSkillAsset, createStaticSkillAssetLoader, type SkillAsset } from '../src/skills/assets.ts';
import {
  isSkillName,
  RECIPE_SKILL_IDS,
  RECIPE_SKILL_NAMES,
  type RecipeSkillId,
  recipeIdFromSkillName,
  recipeSkillName,
  SKILL_NAMES,
} from '../src/skills/constants.ts';
import {
  createSkillRegistry,
  parseSkillResourceUri,
  type RenderedSkillFile,
  skillResourceUri,
} from '../src/skills/registry.ts';
import type { SkillRenderContext } from '../src/skills/render.ts';
import {
  collectPlaceholderKeys,
  RECIPE_SKILL_VERSION,
  renderSkillAsset,
  requestedSkillNames,
  SKILL_PLACEHOLDER_KEYS,
  selectRecipeId,
} from '../src/skills/render.ts';

const RECIPE_STEPS: Record<RecipeSkillId, string> = {
  orchestrator:
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_catalog({ action: "list" }) then agent_spawn then agent_wait then agent_diff then agent_integrate then agent_run({ action: "close" })',
  council:
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_catalog({ action: "list" }) then agent_spawn then agent_send then agent_ask then agent_wait then agent_state({ action: "put" }) then agent_report',
  workflow:
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_state({ action: "list" }) then agent_spawn then agent_wait then agent_report then agent_run({ action: "close" })',
  'pair-review':
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_spawn then agent_diff then agent_send then agent_report then agent_integrate',
  swarm:
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_catalog({ action: "discover" }) then agent_spawn then agent_state({ action: "get" }) then agent_report',
  'map-reduce':
    'agent_run({ action: "create", kind: "{{recipe_id}}" }) then agent_spawn then agent_state({ action: "list" }) then agent_state({ action: "get" }) then agent_wait then agent_report',
};

function frontmatter(name: string, description: string, triggers: string, version: string): string {
  return `---\nname: ${name}\ndescription: ${description}\ntriggers: ${triggers}\nversion: ${version}\n---\n\n`;
}

function recipeAsset(id: RecipeSkillId, version = '3.1'): SkillAsset {
  const name = recipeSkillName(id);
  const body = [
    `# Recipe {{recipe_id}} (v{{recipe_version}})`,
    '',
    'Live: run={{run_id}} root={{root_id}} role={{role}} participant={{participant_name}} session={{session_id}}',
    'Where: cwd={{cwd}} workspace={{workspace_mode}} worktree={{worktree_path}} state={{state_prefix}} channel={{channel}}',
    `Steps: ${RECIPE_STEPS[id]}`,
    'Surface: {{tool_surface}}',
  ].join('\n');
  return buildSkillAsset(name, [
    {
      path: 'SKILL.md',
      content: `${frontmatter(name, `Use when selecting the ${id} recipe for synthetic work.`, `recipe ${id}, ${id}`, version)}${body}`,
    },
    {
      path: 'references/recovery.md',
      content: `Recovery marker for {{recipe_id}} run={{run_id}} root={{root_id}} state={{state_prefix}} cwd={{cwd}}\n`,
    },
    {
      path: 'references/steps.md',
      content: `Reference steps for {{recipe_id}} role={{role}} participant={{participant_name}} channel={{channel}} tool={{tool_surface}}\n`,
    },
  ]);
}

function builtinAsset(name: 'dirijen-agent' | 'dirijen-recall', version: string): SkillAsset {
  return buildSkillAsset(name, [
    {
      path: 'SKILL.md',
      content: `${frontmatter(name, `Builtin ${name} instructions.`, 'builtin, guidance', version)}# ${name}\n\nStatic builtin body.\n`,
    },
    {
      path: 'references/extra.md',
      content: `Extra reference for ${name}.\n`,
    },
  ]);
}

function buildFixtures(): SkillAsset[] {
  return [
    builtinAsset('dirijen-recall', '1.4.0'),
    builtinAsset('dirijen-agent', '1.5.0'),
    ...RECIPE_SKILL_IDS.map((id) => recipeAsset(id)),
  ];
}

const liveContext: SkillRenderContext = {
  runId: 'run_42',
  rootId: 'root_42',
  role: 'coordinator',
  participantName: 'coord_42',
  sessionId: 'ses_42',
  cwd: '/workspace/project',
  workspaceMode: 'worktree',
  worktreePath: '/workspace/wt/coord_42',
  statePrefix: 'recipe:run_42',
  channel: 'coordination',
  toolSurface: 'mcp',
};

test('every recipe id renders live context, exact fixture steps, preserved frontmatter, and dynamic resources', () => {
  for (const id of RECIPE_SKILL_IDS) {
    const asset = recipeAsset(id);
    const rendered = renderSkillAsset(asset, liveContext);
    assert.equal(rendered.name, recipeSkillName(id));
    assert.equal(rendered.kind, 'recipe');
    assert.equal(rendered.recipeId, id);
    assert.equal(rendered.resources, 'dynamic');
    assert.equal(rendered.version, '3.1');
    assert.equal(rendered.description, asset.frontmatter.description);
    assert.deepEqual(rendered.triggers, asset.frontmatter.triggers);
    assert.equal(rendered.files.length, 3);
    assert.equal(rendered.files[0]?.path, 'SKILL.md');
    assert.deepEqual(
      rendered.files.map((file) => file.path),
      ['SKILL.md', 'references/recovery.md', 'references/steps.md'],
    );

    const originalFrontmatter = asset.skillFile.content.slice(
      0,
      asset.skillFile.content.indexOf('\n---\n', 4) + 5,
    );
    const renderedFrontmatter = rendered.skillFile.content.slice(
      0,
      rendered.skillFile.content.indexOf('\n---\n', 4) + 5,
    );
    assert.equal(renderedFrontmatter, originalFrontmatter, 'frontmatter is byte-for-byte preserved');

    const skillText = rendered.skillFile.content;
    assert.equal(collectPlaceholderKeys(skillText).length, 0);
    assert.ok(skillText.includes(`# Recipe ${id} (v3.1)`));
    assert.ok(skillText.includes('run=run_42'));
    assert.ok(skillText.includes('root=root_42'));
    assert.ok(skillText.includes('role=coordinator'));
    assert.ok(skillText.includes('participant=coord_42'));
    assert.ok(skillText.includes('session=ses_42'));
    assert.ok(skillText.includes('cwd=/workspace/project'));
    assert.ok(skillText.includes('workspace=worktree'));
    assert.ok(skillText.includes('worktree=/workspace/wt/coord_42'));
    assert.ok(skillText.includes('state=recipe:run_42'));
    assert.ok(skillText.includes('channel=coordination'));
    assert.ok(skillText.includes('MCP tools are available'));
    const expectedStepPrefix = RECIPE_STEPS[id].replaceAll('{{recipe_id}}', id);
    assert.ok(skillText.includes(expectedStepPrefix), `renders fixture steps for ${id}`);

    const recovery = rendered.files.find((file) => file.path === 'references/recovery.md');
    assert.ok(recovery?.content.includes(`Recovery marker for ${id} run=run_42`));
    assert.equal(recovery?.content.includes('{{'), false);
    const stepsRef = rendered.files.find((file) => file.path === 'references/steps.md');
    assert.ok(stepsRef?.content.includes(`Reference steps for ${id} role=coordinator`));
    assert.ok(stepsRef?.content.includes('tool=MCP tools are available'));

    for (const file of rendered.files) {
      assert.equal(file.bytes, Buffer.byteLength(file.content, 'utf8'));
      assert.equal(file.sha256.length, 64);
    }
    assert.equal(rendered.digest, renderSkillAsset(asset, liveContext).digest, 'deterministic digest');
    const cli = renderSkillAsset(asset, { ...liveContext, toolSurface: 'cli' });
    assert.ok(cli.skillFile.content.includes('This harness cannot consume MCP tools'));
    assert.ok(cli.skillFile.content.includes('CLI fallback'));
    assert.notEqual(cli.digest, rendered.digest);
    const otherRun = renderSkillAsset(asset, { ...liveContext, runId: 'run_43' });
    assert.notEqual(otherRun.digest, rendered.digest);
    assert.equal(JSON.stringify(asset), JSON.stringify(recipeAsset(id)), 'render never mutates asset');
  }
});

test('recipe constants map all ids/names and defaults render version when frontmatter omits it', () => {
  assert.equal(RECIPE_SKILL_NAMES.length, RECIPE_SKILL_IDS.length);
  assert.deepEqual([...SKILL_NAMES], ['dirijen-recall', 'dirijen-agent', ...RECIPE_SKILL_NAMES]);
  for (const id of RECIPE_SKILL_IDS) {
    const name = recipeSkillName(id);
    assert.equal(RECIPE_SKILL_NAMES.includes(name as (typeof RECIPE_SKILL_NAMES)[number]), true);
    assert.equal(recipeSkillName(name), name);
    assert.equal(recipeIdFromSkillName(name), id);
    assert.equal(recipeIdFromSkillName('dirijen-agent'), undefined);
    assert.equal(isSkillName(name), true);
  }
  assert.equal(isSkillName('dirijen-unknown'), false);

  const noVersion = buildSkillAsset('dirijen-recipe-council', [
    {
      path: 'SKILL.md',
      content:
        '---\nname: dirijen-recipe-council\ndescription: Council recipe without version.\n---\n\nrun={{run_id}}\n',
    },
  ]);
  const rendered = renderSkillAsset(noVersion, { runId: 'run_x' });
  assert.equal(rendered.version, RECIPE_SKILL_VERSION);
  assert.ok(rendered.skillFile.content.includes('run=run_x'));
  assert.ok(SKILL_PLACEHOLDER_KEYS.includes('tool_surface'));
  assert.ok(SKILL_PLACEHOLDER_KEYS.includes('state_prefix'));
});

test('registry lists builtins/recipes with consistent static/dynamic resources, digests, and lazy references', async () => {
  const assets = buildFixtures();
  const registry = createSkillRegistry(createStaticSkillAssetLoader(assets));
  const summaries = await registry.list(liveContext);
  assert.equal(summaries.length, assets.length);
  assert.deepEqual(
    summaries.map((summary) => summary.name),
    assets.map((asset) => asset.name),
  );
  for (const name of ['dirijen-agent', 'dirijen-recall'] as const) {
    const summary = summaries.find((entry) => entry.name === name);
    assert.equal(summary?.kind, 'builtin');
    assert.equal(summary?.resources, 'static');
    assert.equal(summary?.recipeId, undefined);
  }
  for (const id of RECIPE_SKILL_IDS) {
    const summary = summaries.find((entry) => entry.name === recipeSkillName(id));
    assert.equal(summary?.kind, 'recipe');
    assert.equal(summary?.recipeId, id);
    assert.equal(summary?.resources, 'dynamic');
    assert.equal(summary?.version, '3.1');
  }
  assert.deepEqual(await registry.list(liveContext), summaries, 'list digests are stable');

  for (const asset of assets) {
    const rendered = await registry.get(asset.name, liveContext);
    assert.ok(rendered);
    const summary = summaries.find((entry) => entry.name === asset.name);
    assert.equal(rendered.digest, summary?.digest);
    assert.deepEqual(await registry.get(asset.name, liveContext), rendered);
    const descriptors = await registry.resources(asset.name, liveContext);
    assert.ok(descriptors);
    assert.equal(descriptors.length, asset.files.length);
    for (const descriptor of descriptors) {
      assert.equal(descriptor.name, asset.name);
      assert.equal(descriptor.uri, skillResourceUri(asset.name, descriptor.path));
      const parsed = parseSkillResourceUri(descriptor.uri);
      assert.deepEqual(parsed, { name: asset.name, path: descriptor.path });
      const read = await registry.readResource(descriptor.uri, liveContext);
      assert.ok(read);
      assert.equal(read.sha256, descriptor.sha256);
      assert.equal(read.bytes, descriptor.bytes);
      assert.equal(read.bytes, Buffer.byteLength(read.content, 'utf8'));
      assert.equal(read.path, descriptor.path);
      assert.equal(read.uri, descriptor.uri);
      assert.equal(read.digest, rendered.digest);
      assert.equal(read.resources, rendered.resources);
      assert.equal(read.version, rendered.version);
    }
    const block = registry.renderSkillBlock(rendered);
    assert.ok(block.includes(`<dirijen_skill name="${asset.name}" kind="${rendered.kind}"`));
    assert.ok(block.includes(`resources="${rendered.resources}"`));
    assert.ok(block.includes(`digest="${rendered.digest}"`));
    for (const reference of asset.references) {
      const referenceRendered: RenderedSkillFile | undefined = rendered.files.find(
        (file) => file.path === reference.path,
      );
      assert.ok(referenceRendered);
      const marker: string = referenceRendered.content.split('\n')[0] ?? '';
      assert.equal(marker.length > 0, true);
      assert.equal(block.includes(marker), false, 'reference bodies stay lazy outside skill prompt blocks');
      const refRead = await registry.readResource(skillResourceUri(asset.name, reference.path), liveContext);
      assert.ok(refRead);
      assert.equal(refRead.content, referenceRendered.content);
      assert.equal(refRead.bytes, referenceRendered.bytes);
      assert.equal(refRead.sha256, referenceRendered.sha256);
      assert.equal(refRead.digest, rendered.digest);
    }
  }

  const builtinDigestA = (await registry.get('dirijen-agent', liveContext))?.digest;
  const builtinDigestB = (await registry.get('dirijen-agent', { runId: 'different_run', toolSurface: 'cli' }))
    ?.digest;
  assert.equal(builtinDigestA, builtinDigestB, 'builtin digest is context independent');
  const recipeDigestMcp = (await registry.get('dirijen-recipe-orchestrator', liveContext))?.digest;
  const recipeDigestCli = (
    await registry.get('dirijen-recipe-orchestrator', { ...liveContext, toolSurface: 'cli' })
  )?.digest;
  assert.notEqual(recipeDigestMcp, recipeDigestCli);

  const index = await registry.buildIndexBlock(liveContext);
  assert.ok(index.includes('<dirijen_skills'));
  for (const summary of summaries) {
    assert.ok(index.includes(`name="${summary.name}"`));
    assert.ok(index.includes(`resources="${summary.resources}"`));
  }
  assert.ok(index.includes('skill_load'));
});

test('selectRecipeId selects each recipe by run kind, meta, context, or prompt mention and defaults mentions to orchestrator', () => {
  for (const id of RECIPE_SKILL_IDS) {
    assert.equal(selectRecipeId({ context: { runKind: id } }), id);
    assert.equal(selectRecipeId({ context: { meta: { recipe: id } } }), id);
    assert.equal(selectRecipeId({ context: { recipe: id } }), id);
    assert.equal(selectRecipeId({ text: `please follow dirijen-recipe-${id}` }), id);
    assert.deepEqual(requestedSkillNames(`dirijen-recipe-${id}`), [recipeSkillName(id)]);
  }
  assert.equal(
    selectRecipeId({
      text: '<dirijen_coordination_mentions> delegate this',
      context: { forceSkills: ['dirijen-recipe-swarm'] },
    }),
    'orchestrator',
  );
  assert.equal(selectRecipeId({ text: '@spawn: worker' }), 'orchestrator');
  assert.equal(selectRecipeId({ text: '@attach: worker' }), 'orchestrator');
  assert.equal(
    selectRecipeId({ text: 'plain', context: { forceSkills: ['dirijen-recipe-pair-review'] } }),
    'pair-review',
  );
  assert.equal(selectRecipeId({ text: 'plain' }), undefined);
});
