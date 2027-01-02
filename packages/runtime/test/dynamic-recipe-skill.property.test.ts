/**
 * Layer-4 fast-check invariants for dynamic recipe skill rendering, escaping,
 * frontmatter preservation, digests, placeholder validation, URI containment,
 * and registry resource manifests.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '@dirijen/platform';
import { DirijenError } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { buildSkillAsset, createStaticSkillAssetLoader, type SkillAsset } from '../src/skills/assets.ts';
import { isSkillName, SKILL_NAMES, type SkillName } from '../src/skills/constants.ts';
import { parseSkillFrontmatter } from '../src/skills/frontmatter.ts';
import { createSkillRegistry, parseSkillResourceUri, skillResourceUri } from '../src/skills/registry.ts';
import {
  collectPlaceholderKeys,
  renderSkillAsset,
  requestedSkillNames,
  SKILL_PLACEHOLDER_KEYS,
  type SkillRenderContext,
} from '../src/skills/render.ts';
import { fcParams } from './setup-fc.ts';

const KNOWN_PLACEHOLDERS = new Set<string>(SKILL_PLACEHOLDER_KEYS);

const MCP_SURFACE_TEXT =
  'MCP tools are available in this session. Call the `agent_*` tools named in this skill; treat CLI examples only as a fallback if a tool is missing from your tool list.';
const CLI_SURFACE_TEXT =
  'This harness cannot consume MCP tools. Use the compact CLI fallback appendix below when present, or ask the coordinator for the equivalent `dirijen agent ...` command.';

const TEMPLATE_FRONTMATTER =
  '---\nname: dirijen-recipe-council\ndescription: Synthetic recipe template for deterministic property tests.\nversion: 3.1\n---\n\n';

const TEMPLATE_BODY = `${SKILL_PLACEHOLDER_KEYS.map((key) => `${key}={{${key}}}`).join(' | ')}\n`;

const recipeTemplate: SkillAsset = buildSkillAsset('dirijen-recipe-council', [
  { path: 'SKILL.md', content: `${TEMPLATE_FRONTMATTER}${TEMPLATE_BODY}` },
  {
    path: 'references/check.md',
    content: 'Ref run={{run_id}} cwd={{cwd}} state={{state_prefix}} tool={{tool_surface}}\n',
  },
]);

const builtinAsset: SkillAsset = buildSkillAsset('dirijen-agent', [
  {
    path: 'SKILL.md',
    content:
      '---\nname: dirijen-agent\ndescription: Synthetic builtin template.\ntriggers: builtin, agent\nversion: 1.0.0\n---\n\nStatic builtin body.\n',
  },
  { path: 'references/extra.md', content: 'Static builtin reference.\n' },
]);

interface GeneratedContext {
  readonly runId: string;
  readonly rootId: string;
  readonly role: string;
  readonly participantName: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly workspaceMode: string;
  readonly worktreePath: string;
  readonly statePrefix: string;
  readonly channel: string;
  readonly toolSurface: 'mcp' | 'cli';
}

const textArb = fc.oneof(
  fc.string({ maxLength: 20 }),
  fc.constantFrom('', 'run_1', '{{run_id}}', '{{tool_surface}}', '<tag>&value', 'a<b>c&d'),
);

const generatedContextArb: fc.Arbitrary<GeneratedContext> = fc.record({
  runId: textArb,
  rootId: textArb,
  role: textArb,
  participantName: textArb,
  sessionId: textArb,
  cwd: textArb,
  workspaceMode: textArb,
  worktreePath: textArb,
  statePrefix: textArb,
  channel: textArb,
  toolSurface: fc.constantFrom('mcp' as const, 'cli' as const),
});

function escapeValue(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function oracleValues(context: GeneratedContext): Record<string, string> {
  return {
    recipe_id: 'council',
    recipe_version: '3.1',
    run_id: escapeValue(context.runId),
    root_id: escapeValue(context.rootId),
    role: escapeValue(context.role),
    participant_name: escapeValue(context.participantName),
    session_id: escapeValue(context.sessionId),
    cwd: escapeValue(context.cwd),
    workspace_mode: escapeValue(context.workspaceMode),
    worktree_path: escapeValue(context.worktreePath),
    state_prefix: escapeValue(context.statePrefix),
    channel: escapeValue(context.channel),
    tool_surface: escapeValue(context.toolSurface === 'cli' ? CLI_SURFACE_TEXT : MCP_SURFACE_TEXT),
  };
}

function oracleRender(template: string, context: GeneratedContext): string {
  const values = oracleValues(context);
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (whole, key: string) => values[key] ?? whole);
}

function toRenderContext(context: GeneratedContext): SkillRenderContext {
  return {
    runId: context.runId,
    rootId: context.rootId,
    role: context.role,
    participantName: context.participantName,
    sessionId: context.sessionId,
    cwd: context.cwd,
    workspaceMode: context.workspaceMode,
    worktreePath: context.worktreePath,
    statePrefix: context.statePrefix,
    channel: context.channel,
    toolSurface: context.toolSurface,
  };
}

function safeTextArb(): fc.Arbitrary<string> {
  return fc.string({ maxLength: 16 }).map((value) => value.replaceAll('{', '(').replaceAll('}', ')'));
}

const safeContextArb: fc.Arbitrary<GeneratedContext> = fc.record({
  runId: safeTextArb(),
  rootId: safeTextArb(),
  role: safeTextArb(),
  participantName: safeTextArb(),
  sessionId: safeTextArb(),
  cwd: safeTextArb(),
  workspaceMode: safeTextArb(),
  worktreePath: safeTextArb(),
  statePrefix: safeTextArb(),
  channel: safeTextArb(),
  toolSurface: fc.constantFrom('mcp' as const, 'cli' as const),
});

test('property: rendering resolves every known placeholder and preserves frontmatter for arbitrary context', async () => {
  await fc.assert(
    fc.property(safeContextArb, (context) => {
      const rendered = renderSkillAsset(recipeTemplate, toRenderContext(context));
      assert.equal(collectPlaceholderKeys(rendered.skillFile.content).length, 0);
      assert.equal(rendered.skillFile.content.includes('{{'), false);
      assert.equal(rendered.skillFile.content.includes('}}'), false);
      assert.equal(rendered.skillFile.content.slice(0, TEMPLATE_FRONTMATTER.length), TEMPLATE_FRONTMATTER);
      const parsed = parseSkillFrontmatter(rendered.skillFile.content);
      assert.equal(parsed?.name, 'dirijen-recipe-council');
      assert.equal(parsed?.description, 'Synthetic recipe template for deterministic property tests.');
      assert.equal(parsed?.version, '3.1');
      const body = rendered.skillFile.content.slice(TEMPLATE_FRONTMATTER.length);
      assert.equal(body, oracleRender(TEMPLATE_BODY, context));
      const reference = rendered.files.find((file) => file.path === 'references/check.md');
      assert.equal(
        reference?.content,
        oracleRender(
          'Ref run={{run_id}} cwd={{cwd}} state={{state_prefix}} tool={{tool_surface}}\n',
          context,
        ),
      );
      for (const file of rendered.files) {
        assert.equal(collectPlaceholderKeys(file.content).length, 0);
      }
    }),
    fcParams,
  );
});

test('property: arbitrary context (including braces) is single-pass escaped and never reinterpreted as template syntax', async () => {
  await fc.assert(
    fc.property(generatedContextArb, (context) => {
      const rendered = renderSkillAsset(recipeTemplate, toRenderContext(context));
      const content = rendered.skillFile.content;
      assert.equal(content.slice(0, TEMPLATE_FRONTMATTER.length), TEMPLATE_FRONTMATTER);
      const body = content.slice(TEMPLATE_FRONTMATTER.length);
      assert.equal(body, oracleRender(TEMPLATE_BODY, context));
      assert.equal(
        body,
        oracleRender(TEMPLATE_BODY, context).replaceAll('\r\n', '\n'),
        'rendering is deterministic and preserves line endings for LF templates',
      );
      // The template contains no raw markup characters; escaped live values must not introduce any.
      if (content.includes('<') || content.includes('>')) {
        assert.fail('escaped output contains raw < or > from live context');
      }
      if (/&(?!amp;|lt;|gt;)/.test(content)) {
        assert.fail('escaped output contains raw & from live context');
      }
      const reference = rendered.files.find((file) => file.path === 'references/check.md');
      assert.equal(
        reference?.content,
        oracleRender(
          'Ref run={{run_id}} cwd={{cwd}} state={{state_prefix}} tool={{tool_surface}}\n',
          context,
        ),
      );
      if (reference !== undefined && (reference.content.includes('<') || reference.content.includes('>'))) {
        assert.fail('escaped reference contains raw < or >');
      }
    }),
    fcParams,
  );
});

test('property: digest/version/resources are deterministic and byte sizes match UTF-8 content', async () => {
  await fc.assert(
    fc.property(generatedContextArb, (context) => {
      const renderContext = toRenderContext(context);
      const first = renderSkillAsset(recipeTemplate, renderContext);
      const second = renderSkillAsset(recipeTemplate, renderContext);
      assert.equal(first.digest, second.digest);
      assert.deepEqual(first.files, second.files);
      assert.equal(first.resources, 'dynamic');
      assert.equal(first.kind, 'recipe');
      assert.equal(first.version, '3.1');
      for (const file of first.files) {
        assert.equal(file.bytes, Buffer.byteLength(file.content, 'utf8'));
        assert.equal(file.sha256, sha256Hex(file.content));
      }
      const expectedDigest = sha256Hex(
        first.files
          .map((file) => `${file.path}\0${file.sha256}`)
          .sort((a, b) => a.localeCompare(b))
          .join('\n'),
      );
      assert.equal(first.digest, expectedDigest);

      const changed = renderSkillAsset(recipeTemplate, {
        ...renderContext,
        runId: `${context.runId}_changed`,
      });
      assert.notEqual(changed.digest, first.digest);
      assert.notEqual(changed.skillFile.content, first.skillFile.content);

      const builtinA = renderSkillAsset(builtinAsset, renderContext);
      const builtinB = renderSkillAsset(builtinAsset, {
        ...renderContext,
        runId: `${context.runId}_other`,
        toolSurface: context.toolSurface === 'mcp' ? 'cli' : 'mcp',
      });
      assert.equal(builtinA.resources, 'static');
      assert.equal(builtinA.digest, builtinB.digest);
      assert.equal(builtinA.skillFile.content, builtinAsset.skillFile.content);
    }),
    fcParams,
  );
});

test('property: any unknown placeholder key in a template is rejected', async () => {
  const unknownKeyArb = fc
    .stringMatching(/^[a-z][a-z0-9_]{2,12}$/)
    .filter((key) => !KNOWN_PLACEHOLDERS.has(key));

  await fc.assert(
    fc.property(unknownKeyArb, fc.constantFrom('recipe' as const, 'builtin' as const), (key, kind) => {
      const assetName = kind === 'recipe' ? 'dirijen-recipe-council' : 'dirijen-agent';
      const asset = buildSkillAsset(assetName, [
        {
          path: 'SKILL.md',
          content: `---\nname: ${assetName}\ndescription: Unknown placeholder fixture.\n---\n\nBody {{${key}}}\n`,
        },
      ]);
      let thrown: unknown;
      try {
        renderSkillAsset(asset, { runId: 'run_1' });
      } catch (error) {
        thrown = error;
      }
      assert.ok(thrown instanceof DirijenError, 'unknown placeholder throws DirijenError');
      assert.equal(thrown.code, 'INVALID_STATE');
      assert.match(thrown.message, new RegExp(`unknown skill template placeholder '\\{\\{${key}\\}\\}'`));
    }),
    fcParams,
  );
});

test('property: requested skill names are deduped and constrained to known registry names', async () => {
  const candidateArb = fc.constantFrom(
    'dirijen-recall',
    'dirijen-agent',
    'dirijen-plugin',
    'dirijen-recipe-council',
    'dirijen-recipe-x',
    'dirijen-unknown',
    'dirijen-agent-extra',
    'dirijen-',
  );
  await fc.assert(
    fc.property(fc.array(candidateArb, { maxLength: 32 }), (candidates) => {
      const actual = requestedSkillNames(candidates.join(' ; '));
      const expected = [...new Set(candidates.filter((name) => isSkillName(name)))];
      assert.deepEqual(actual, expected);
      assert.equal(new Set(actual).size, actual.length);
    }),
    fcParams,
  );
});

test('property: skillResourceUri/parseSkillResourceUri roundtrip valid paths and reject traversals', async () => {
  const validNameArb = fc.constantFrom<SkillName>(...SKILL_NAMES);
  const segmentArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
  const validPathArb = fc.oneof(
    fc.constant('SKILL.md'),
    segmentArb.map((segment) => `references/${segment}.md`),
  );
  const badPathArb = fc.constantFrom(
    '../SKILL.md',
    '..',
    'references/../escape.md',
    'references/%2e%2e/escape.md',
    'references%2fescape.md',
    'references\\escape.md',
    'references/escape.md?download=1',
    'references/escape.md#frag',
    '/etc/passwd',
    'references/./escape.md',
    'references//escape.md',
    'references/escape.md/extra',
    'references/escape.txt',
    'references/',
    'AGENTS.md',
    '',
  );

  await fc.assert(
    fc.property(validNameArb, validPathArb, (name, path) => {
      const uri = skillResourceUri(name, path);
      assert.deepEqual(parseSkillResourceUri(uri), { name, path });
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(validNameArb, badPathArb, (name, path) => {
      const uri = skillResourceUri(name, path);
      assert.equal(parseSkillResourceUri(uri), null, `rejects invalid path in ${uri}`);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.constantFrom('unknown-skill', '../dirijen-agent', 'dirijen-agent/../x', '', 'other'),
      validPathArb,
      (name, path) => {
        assert.equal(parseSkillResourceUri(`skill://dirijen/${name}/${path}`), null);
        assert.equal(parseSkillResourceUri(`skill://other/${name}/${path}`), null);
      },
    ),
    fcParams,
  );

  const queryOrHashArb = fc.constantFrom('?token=1', '#frag', '?a=1#b', '\\x.md');
  await fc.assert(
    fc.property(validNameArb, queryOrHashArb, (name, suffix) => {
      assert.equal(parseSkillResourceUri(`skill://dirijen/${name}/SKILL.md${suffix}`), null);
    }),
    fcParams,
  );
});

test('property: registry resources manifest sha/bytes/digest match readResource for arbitrary contexts', async () => {
  const registry = createSkillRegistry(createStaticSkillAssetLoader([recipeTemplate, builtinAsset]));
  const fixtureNameArb = fc.constantFrom('dirijen-recipe-council', 'dirijen-agent');

  await fc.assert(
    fc.asyncProperty(generatedContextArb, fixtureNameArb, async (context, name) => {
      const renderContext = toRenderContext(context);
      const rendered = await registry.get(name, renderContext);
      assert.ok(rendered);
      const descriptors = await registry.resources(name, renderContext);
      assert.ok(descriptors);
      assert.equal(descriptors.length, rendered.files.length);
      for (const descriptor of descriptors) {
        assert.notEqual(parseSkillResourceUri(descriptor.uri), null);
        const read = await registry.readResource(descriptor.uri, renderContext);
        assert.ok(read);
        assert.equal(read.uri, descriptor.uri);
        assert.equal(read.name, name);
        assert.equal(read.path, descriptor.path);
        assert.equal(read.sha256, descriptor.sha256);
        assert.equal(read.bytes, descriptor.bytes);
        assert.equal(read.bytes, Buffer.byteLength(read.content, 'utf8'));
        assert.equal(sha256Hex(read.content), read.sha256);
        assert.equal(read.digest, rendered.digest);
        assert.equal(read.resources, rendered.resources);
        assert.equal(read.version, rendered.version);
      }
      const summary = (await registry.list(renderContext)).find((entry) => entry.name === name);
      assert.equal(summary?.digest, rendered.digest);
      assert.equal(summary?.resources, rendered.resources);
    }),
    fcParams,
  );
});
