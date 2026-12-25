/**
 * `dirijen agent state` command.
 */
import { CoordError, type CoordStateEntry } from '@dirijen/coordination';
import { parseCount, parseJson, printJson } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import { clientFor } from '../helpers.ts';

function parseJsonValue(raw: string | undefined): unknown {
  if (raw === undefined) throw new CoordError('INVALID_STATE', 'missing --value <json>');
  const parsed = parseJson(raw);
  if (!parsed.ok) throw new CoordError('INVALID_STATE', `invalid JSON for --value: ${parsed.error}`);
  return parsed.value;
}

export const state: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'list';
  const rootId = ctx.args.flag('root');

  if (sub === 'get') {
    const key = ctx.args.positional(2);
    if (!key) throw new Error('usage: dirijen agent state get <key> [--root <id>] [--json]');
    const entry = await client.call<CoordStateEntry | null>('state.get', {
      key,
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, entry);
    if (!entry) return ctx.out('null');
    return ctx.out(`${entry.key} (v${entry.version}) = ${JSON.stringify(entry.value)}`);
  }

  if (sub === 'put' || sub === 'cas') {
    const key = ctx.args.positional(2);
    const rawValue = ctx.args.flag('value');
    if (!key || rawValue === undefined) {
      throw new Error(
        `usage: dirijen agent state ${sub} <key> --value '<json>'${sub === 'cas' ? ' (--create | --expected-version <n>)' : ''}`,
      );
    }
    const expectedVersion = ctx.args.has('create')
      ? 0
      : parseCount('expected-version', ctx.args.flag('expected-version'));
    if (sub === 'cas' && expectedVersion === undefined) {
      throw new Error('dirijen agent state cas requires --create or --expected-version <n>');
    }
    const entry = await client.call<CoordStateEntry>('state.put', {
      key,
      value: parseJsonValue(rawValue),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, entry);
    return ctx.out(`${entry.key} v${entry.version}`);
  }

  if (sub === 'delete') {
    const key = ctx.args.positional(2);
    if (!key) throw new Error('usage: dirijen agent state delete <key> [--expected-version <n>]');
    const expectedVersion = parseCount('expected-version', ctx.args.flag('expected-version'));
    const res = await client.call<{ deleted: boolean }>('state.delete', {
      key,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, res);
    return ctx.out(res.deleted ? `deleted ${key}` : `key '${key}' not found`);
  }

  if (sub !== 'list') {
    throw new Error(`unknown state subcommand '${sub}' (expected get|put|cas|delete|list)`);
  }
  const prefix = ctx.args.flag('prefix');
  const limit = parseCount('limit', ctx.args.flag('limit'));
  const entries = await client.call<CoordStateEntry[]>('state.list', {
    ...(rootId !== undefined ? { rootId } : {}),
    ...(prefix !== undefined ? { prefix } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, entries);
  for (const e of entries) {
    ctx.out(`${e.key} (v${e.version} by ${e.updatedBy}) = ${JSON.stringify(e.value)}`);
  }
};
