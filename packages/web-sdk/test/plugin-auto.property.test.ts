/**
 * Auto mode rules (plan T-13). Each property is one safety claim from the module header:
 * no grant without opting in, no destructive tool, no shared job, mention wins, bounded cards.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  type AutoPluginInput,
  autoModeProblem,
  claimConflicts,
  MAX_AUTO_CARDS,
  PLUGIN_AUTO_MODES,
  resolveAutoGrants,
} from '../src/contracts/plugin-auto.ts';
import { PLUGIN_INDEX_TAG, renderPluginIndexBlock } from '../src/contracts/plugin-index-block.ts';

const IDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
const CLAIMS = ['tasks.board', 'notes.search', 'files.sync'];

const toolArb = fc.record({
  name: fc.constantFrom('list', 'get', 'create', 'move', 'update', 'delete'),
  readOnly: fc.boolean(),
  destructive: fc.boolean(),
});

const pluginArb = (id: string): fc.Arbitrary<AutoPluginInput> =>
  fc.record({
    id: fc.constant(id),
    mode: fc.constantFrom(...PLUGIN_AUTO_MODES),
    claims: fc.subarray([...CLAIMS]),
    useWhen: fc.string({ maxLength: 40 }),
    avoidWhen: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
    tools: fc.uniqueArray(toolArb, { selector: (tool) => tool.name, maxLength: 5 }).map((tools) =>
      // Effective destructive is false for read-only tools, as the registry computes it.
      tools.map((tool) => ({ ...tool, destructive: tool.readOnly ? false : tool.destructive })),
    ),
  });

const pluginsArb = fc
  .subarray(IDS, { minLength: 0, maxLength: IDS.length })
  .chain((ids) => fc.tuple(...ids.map(pluginArb)))
  .map((plugins) => plugins as AutoPluginInput[]);

const mentionedArb = fc.subarray(IDS);

const toolsOf = (plugin: AutoPluginInput) => new Map(plugin.tools.map((tool) => [tool.name, tool]));

test('a plugin in mention mode never gets a grant or a card', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      const { grants, cards } = resolveAutoGrants(plugins, mentioned);
      const mentionMode = new Set(plugins.filter((p) => p.mode === 'mention').map((p) => p.id));
      for (const grant of grants) assert.ok(!mentionMode.has(grant.pluginId));
      for (const card of cards) assert.ok(!mentionMode.has(card.id));
    }),
  );
});

test('a destructive tool is never granted, and writes need auto-write', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      for (const grant of resolveAutoGrants(plugins, mentioned).grants) {
        const plugin = plugins.find((p) => p.id === grant.pluginId);
        assert.ok(plugin);
        const known = toolsOf(plugin);
        for (const name of grant.tools) {
          const tool = known.get(name);
          assert.ok(tool, 'only tools the plugin declares');
          assert.equal(tool.destructive, false);
          if (!tool.readOnly) assert.equal(plugin.mode, 'auto-write');
        }
        const hasWrite = grant.tools.some((name) => known.get(name)?.readOnly === false);
        assert.equal(grant.mode, hasWrite ? 'read-write' : 'read-only');
      }
    }),
  );
});

test('two Auto plugins that share a claim never both get a grant', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      const granted = new Set(resolveAutoGrants(plugins, mentioned).grants.map((g) => g.pluginId));
      for (const [, ids] of claimConflicts(plugins)) {
        const live = ids.filter((id) => granted.has(id));
        assert.ok(live.length <= 1, `claim shared by granted plugins: ${live.join(',')}`);
        assert.equal(live.length, 0, 'a conflict is fail-safe: none of them is granted');
      }
    }),
  );
});

test('a mentioned plugin wins: an Auto plugin sharing its claim gets nothing', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      const claimsOfMentioned = new Set(
        plugins.filter((p) => mentioned.includes(p.id)).flatMap((p) => p.claims),
      );
      for (const grant of resolveAutoGrants(plugins, mentioned).grants) {
        const plugin = plugins.find((p) => p.id === grant.pluginId);
        assert.ok(plugin);
        assert.ok(!mentioned.includes(plugin.id), 'a mentioned plugin is granted by its mention, not Auto');
        assert.ok(plugin.claims.every((claim) => !claimsOfMentioned.has(claim)));
      }
    }),
  );
});

test('cards are bounded, single-line, and only for granted plugins', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      const { grants, cards } = resolveAutoGrants(plugins, mentioned);
      assert.ok(cards.length <= MAX_AUTO_CARDS);
      const granted = new Set(grants.map((g) => g.pluginId));
      for (const card of cards) {
        assert.ok(granted.has(card.id));
        for (const line of [card.useWhen, card.avoidWhen ?? '']) {
          assert.ok(line.length <= 200);
          assert.ok([...line].every((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f));
        }
      }
      const rendered = renderPluginIndexBlock(cards);
      assert.equal(rendered === '', cards.length === 0);
      if (rendered !== '') assert.ok(rendered.includes(PLUGIN_INDEX_TAG));
    }),
  );
});

test('resolution is deterministic and independent of input order', async () => {
  await fc.assert(
    fc.property(pluginsArb, mentionedArb, (plugins, mentioned) => {
      const forward = resolveAutoGrants(plugins, mentioned);
      const reversed = resolveAutoGrants([...plugins].reverse(), mentioned);
      assert.deepEqual(forward, reversed);
    }),
  );
});

test('a mode change the host accepts leaves that plugin in no claim conflict', async () => {
  await fc.assert(
    fc.property(
      pluginsArb,
      fc.constantFrom(...IDS),
      fc.constantFrom(...PLUGIN_AUTO_MODES),
      (plugins, id, mode) => {
        const problem = autoModeProblem(plugins, id, mode);
        if (problem !== undefined || !plugins.some((p) => p.id === id)) return;
        const next = plugins.map((p) => (p.id === id ? { ...p, mode } : p));
        for (const [, ids] of claimConflicts(next)) assert.ok(!ids.includes(id));
      },
    ),
  );
});

test('the chooser example: a second plugin cannot take a job the first holds', () => {
  const board = (id: string, mode: AutoPluginInput['mode']): AutoPluginInput => ({
    id,
    mode,
    claims: ['tasks.board'],
    useWhen: 'Track tasks.',
    tools: [{ name: 'create', readOnly: false, destructive: false }],
  });
  const plugins = [board('kanban', 'auto-write'), board('other-board', 'mention')];
  assert.match(
    autoModeProblem(plugins, 'other-board', 'auto-write') ?? '',
    /already belongs to Auto plugin kanban/,
  );
  assert.equal(
    autoModeProblem(plugins, 'kanban', 'auto-read'),
    "plugin 'kanban' has no tool allowed in auto-read",
  );
});
