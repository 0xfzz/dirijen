/**
 * Auto mode: let an agent use a plugin without an `@plugin:<id>` mention.
 *
 * Pure rules, no I/O. A mention does two jobs today: it picks the plugin and it grants permission.
 * Auto splits them: the user grants permission once per plugin (its mode), and the agent picks
 * from a short card. The host turns the result into the same turn grant a mention builds, so
 * `plugin_execute` still fails closed.
 *
 * Safety properties, all covered by property tests:
 *  - a plugin in `mention` mode gets nothing;
 *  - a destructive tool is never granted;
 *  - two Auto plugins that share a claim never both get a grant;
 *  - a plugin the prompt mentions wins over any Auto plugin that shares one of its claims;
 *  - cards are capped, single-line, and only for plugins that got a grant.
 */

import type { PluginExecutionGrant } from './plugin-mentions.ts';

export const PLUGIN_AUTO_MODES = ['mention', 'auto-read', 'auto-write'] as const;
export type PluginAutoMode = (typeof PLUGIN_AUTO_MODES)[number];

/** At most this many cards are shown, so the index stays a few lines. */
export const MAX_AUTO_CARDS = 8;
const MAX_CARD_LINE_CHARS = 200;

export interface AutoPluginTool {
  readonly name: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
}

export interface AutoPluginInput {
  readonly id: string;
  readonly mode: PluginAutoMode;
  /** From the manifest `agent` block; empty when the plugin has none (so it cannot be Auto). */
  readonly claims: readonly string[];
  readonly useWhen?: string | undefined;
  readonly avoidWhen?: string | undefined;
  readonly tools: readonly AutoPluginTool[];
}

export interface AutoPluginCard {
  readonly id: string;
  readonly claims: readonly string[];
  readonly useWhen: string;
  readonly avoidWhen?: string;
}

export interface AutoResolution {
  readonly grants: readonly PluginExecutionGrant[];
  readonly cards: readonly AutoPluginCard[];
}

export function isPluginAutoMode(value: unknown): value is PluginAutoMode {
  return typeof value === 'string' && (PLUGIN_AUTO_MODES as readonly string[]).includes(value);
}

const isAuto = (plugin: AutoPluginInput): boolean => plugin.mode !== 'mention';

/** Tools an Auto mode may run: reads, plus non-destructive writes only in `auto-write`. */
export function autoToolsFor(
  mode: PluginAutoMode,
  tools: readonly AutoPluginTool[],
): readonly AutoPluginTool[] {
  if (mode === 'mention') return [];
  return tools.filter((tool) => tool.readOnly || (mode === 'auto-write' && !tool.destructive));
}

/** Claim -> ids of Auto plugins holding it, for claims held by more than one. */
export function claimConflicts(plugins: readonly AutoPluginInput[]): ReadonlyMap<string, readonly string[]> {
  const holders = new Map<string, string[]>();
  for (const plugin of plugins) {
    if (!isAuto(plugin)) continue;
    for (const claim of plugin.claims) {
      const list = holders.get(claim) ?? [];
      if (!list.includes(plugin.id)) list.push(plugin.id);
      holders.set(claim, list);
    }
  }
  return new Map(
    [...holders].filter(([, ids]) => ids.length > 1).map(([claim, ids]) => [claim, [...ids].sort()]),
  );
}

/**
 * Why `id` cannot switch to `mode` right now, or `undefined` when it can.
 * Setting a mode is where a collision is settled: the user picks which plugin keeps the job.
 */
export function autoModeProblem(
  plugins: readonly AutoPluginInput[],
  id: string,
  mode: PluginAutoMode,
): string | undefined {
  if (mode === 'mention') return undefined;
  const target = plugins.find((plugin) => plugin.id === id);
  if (target === undefined) return `unknown plugin '${id}'`;
  if (target.claims.length === 0) return `plugin '${id}' declares no agent block, so it cannot be Auto`;
  if (autoToolsFor(mode, target.tools).length === 0) return `plugin '${id}' has no tool allowed in ${mode}`;
  const next = plugins.map((plugin) => (plugin.id === id ? { ...plugin, mode } : plugin));
  for (const [claim, ids] of claimConflicts(next)) {
    if (ids.includes(id)) {
      const others = ids.filter((other) => other !== id).join(', ');
      return `job '${claim}' already belongs to Auto plugin ${others}; switch it to mention first`;
    }
  }
  return undefined;
}

function cardLine(value: string): string {
  let out = '';
  let spaced = true;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    const blank = code < 0x20 || code === 0x7f || ch === ' ';
    if (blank) {
      if (!spaced) out += ' ';
      spaced = true;
    } else {
      out += ch;
      spaced = false;
    }
  }
  const trimmed = out.trim();
  return trimmed.length <= MAX_CARD_LINE_CHARS
    ? trimmed
    : `${trimmed.slice(0, MAX_CARD_LINE_CHARS - 1).trimEnd()}…`;
}

/**
 * Decide which non-mentioned plugins get a turn grant and a card.
 * `mentionedIds` are plugins this prompt mentions; their mention grant is built elsewhere.
 */
export function resolveAutoGrants(
  plugins: readonly AutoPluginInput[],
  mentionedIds: readonly string[],
): AutoResolution {
  const sorted = [...plugins].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const mentioned = new Set(mentionedIds);
  const conflicted = new Set([...claimConflicts(sorted).values()].flat());
  const mentionedClaims = new Set(
    sorted.filter((plugin) => mentioned.has(plugin.id)).flatMap((plugin) => plugin.claims),
  );
  const grants: PluginExecutionGrant[] = [];
  const cards: AutoPluginCard[] = [];
  for (const plugin of sorted) {
    if (!isAuto(plugin) || plugin.claims.length === 0 || mentioned.has(plugin.id)) continue;
    if (conflicted.has(plugin.id)) continue;
    if (plugin.claims.some((claim) => mentionedClaims.has(claim))) continue;
    const tools = autoToolsFor(plugin.mode, plugin.tools);
    if (tools.length === 0) continue;
    grants.push({
      pluginId: plugin.id,
      tools: tools.map((tool) => tool.name),
      mode: tools.some((tool) => !tool.readOnly) ? 'read-write' : 'read-only',
    });
    const useWhen = cardLine(plugin.useWhen ?? '');
    const avoidWhen = cardLine(plugin.avoidWhen ?? '');
    cards.push({
      id: plugin.id,
      claims: plugin.claims,
      useWhen,
      ...(avoidWhen !== '' ? { avoidWhen } : {}),
    });
  }
  return { grants, cards: cards.slice(0, MAX_AUTO_CARDS) };
}
