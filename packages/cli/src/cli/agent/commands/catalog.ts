/**
 * `dirijen agent catalog` command.
 */
import type { DiscoveredAdapterInfo, ResolvedCatalogEntry } from '@dirijen/coordination';
import { CLI_AGENT_DEFAULTS } from '../../config.ts';
import { parseCount, printJson } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import { clientFor, parseListFlag } from '../helpers.ts';

export const catalog: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1);
  const cwd = ctx.args.flag('cwd') ?? ctx.cwd;

  if (sub === 'set') {
    const profileId = ctx.args.positional(2);
    const adapterId = ctx.args.flag('adapter');
    const model = ctx.args.flag('model');
    const costTier = ctx.args.flag('cost') ?? CLI_AGENT_DEFAULTS.costTier;
    const goodFor = ctx.args.flag('good-for');
    if (!profileId || !adapterId || model === undefined || !goodFor) {
      throw new Error(
        'usage: dirijen agent catalog set <profileId> --adapter <id> --model <id|none> --cost <tier> --capabilities <a,b> --good-for "<text>"',
      );
    }
    const capabilities = parseListFlag(ctx, 'capabilities') ?? [];
    const title = ctx.args.flag('title') ?? profileId;
    const avoidFor = ctx.args.flag('avoid-for');
    const effort = ctx.args.flag('effort');
    const permissionMode = ctx.args.flag('permission');
    const priority = parseCount('priority', ctx.args.flag('priority')) ?? CLI_AGENT_DEFAULTS.priority;
    const enabled = !ctx.args.has('disable');
    const scope = ctx.args.flag('scope') ?? CLI_AGENT_DEFAULTS.scope;

    const entry = await client.call('catalog.set', {
      id: profileId,
      title,
      adapterId,
      model: model === 'none' ? null : model,
      costTier,
      capabilities,
      goodFor,
      ...(avoidFor !== undefined ? { avoidFor } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      priority,
      enabled,
      scope,
      cwd,
    });
    if (ctx.args.has('json')) return printJson(ctx, entry);
    return ctx.out(`saved profile ${profileId} (${adapterId}:${model}) [${costTier}]`);
  }

  if (sub === 'remove') {
    const profileId = ctx.args.positional(2);
    if (!profileId) throw new Error('usage: dirijen agent catalog remove <profileId>');
    const scope = ctx.args.flag('scope') ?? CLI_AGENT_DEFAULTS.scope;
    const res = await client.call<{ removed: boolean }>('catalog.remove', { id: profileId, scope, cwd });
    if (ctx.args.has('json')) return printJson(ctx, res);
    return ctx.out(res.removed ? `removed ${profileId}` : `profile '${profileId}' not found in ${scope}`);
  }

  if (ctx.args.has('discover')) {
    const discovered = await client.call<readonly DiscoveredAdapterInfo[]>('catalog.discover');
    if (ctx.args.has('json')) return printJson(ctx, discovered);
    for (const adapter of discovered) {
      ctx.out(
        `${adapter.adapterId} (${adapter.adapterName}) ready=${adapter.ready} selectable=${adapter.selectable}`,
      );
      for (const m of adapter.models) {
        const profiles = m.catalogProfileIds.length > 0 ? ` [${m.catalogProfileIds.join(',')}]` : '';
        ctx.out(`  - ${m.id}${profiles}`);
      }
    }
    return;
  }

  const forCaps = parseListFlag(ctx, 'for');
  const maxCostTier = ctx.args.flag('max-cost');
  const excludeProfiles = parseListFlag(ctx, 'exclude');
  if (forCaps !== undefined && forCaps.length > 0) {
    const rec = await client.call<ResolvedCatalogEntry>('catalog.recommend', {
      capabilities: forCaps,
      ...(maxCostTier !== undefined ? { maxCostTier } : {}),
      ...(excludeProfiles !== undefined ? { excludeProfiles } : {}),
      cwd,
    });
    if (ctx.args.has('json')) return printJson(ctx, rec);
    return ctx.out(
      `${rec.id} ${rec.adapterId}:${rec.model ?? 'fixed'} cost=${rec.costTier} caps=${rec.capabilities.join(',')} — ${rec.goodFor}`,
    );
  }

  const entries = await client.call<ResolvedCatalogEntry[]>('catalog.list', {
    cwd,
    onlyReady: !ctx.args.has('all'),
    ...(maxCostTier !== undefined ? { maxCostTier } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, entries);
  if (entries.length === 0) {
    ctx.out(
      'no catalog profiles configured (fill the agent catalog in Settings → Agent Catalog or `dirijen agent catalog set` from your own terminal)',
    );
    return;
  }
  for (const e of entries) {
    const modelLabel = `${e.adapterId}:${e.model ?? 'fixed'}`;
    const readyLabel = e.ready ? 'yes' : `no(${e.unavailableReason ?? 'unavailable'})`;
    ctx.out(
      `${e.id} ${modelLabel} cost=${e.costTier} ready=${readyLabel} caps=${e.capabilities.join(',')} — ${e.goodFor}`,
    );
  }
};
