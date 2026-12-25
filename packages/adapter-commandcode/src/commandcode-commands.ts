/**
 * Offline discovery of Command Code's slash commands and skills.
 *
 * Live ACP `available_commands_update` is authoritative inside a session; this
 * mirrors the same project/user sources for hosts that list before opening one.
 */
import { join } from 'node:path';
import {
  type CommandDirectorySource,
  discoverCommandsFromSources,
  resolveHomeDir,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, Command } from '@dirijen/protocol/adapter';
import { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

async function hasSkillFile(ctx: AdapterCtx, dir: string): Promise<boolean> {
  try {
    return (await ctx.fs.stat(join(dir, 'SKILL.md'))).isFile();
  } catch {
    return false;
  }
}

async function skillSources(
  ctx: AdapterCtx,
  root: string,
  prefix: string,
  depth = 0,
): Promise<CommandDirectorySource[]> {
  if (depth > 10) return [];
  const entries = await ctx.fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const parents = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(root, entry.name);
    if (await hasSkillFile(ctx, child)) parents.add(root);
    for (const source of await skillSources(ctx, child, prefix, depth + 1)) parents.add(source.dir);
  }
  return [...parents].map((dir) => ({ dir, kind: 'skills' as const, prefix }));
}

export async function listCommandCodeCommands(
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<Command[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const home = resolveHomeDir(opts.env, ctx.homeDir());
  const { homeDir, commandsDir, skillsDir, agentsDir } = COMMAND_CODE_DESCRIPTOR.paths;
  const agentSkills = join(agentsDir, skillsDir);
  const sources: CommandDirectorySource[] = [];
  if (opts.cwd) {
    sources.push({ dir: join(opts.cwd, homeDir, commandsDir), kind: 'markdown' });
    sources.push(...(await skillSources(ctx, join(opts.cwd, homeDir, skillsDir), 'skill:')));
    sources.push(...(await skillSources(ctx, join(opts.cwd, agentSkills), 'skill:')));
  }
  sources.push({ dir: join(home, homeDir, commandsDir), kind: 'markdown' });
  sources.push(...(await skillSources(ctx, join(home, homeDir, skillsDir), 'skill:')));
  sources.push(...(await skillSources(ctx, join(home, agentSkills), 'skill:')));
  return discoverCommandsFromSources(sources, [], {
    fs: {
      readDir: (dir) => ctx.fs.readdir(dir, { withFileTypes: true }),
      readFile: (file) => ctx.fs.readFile(file, 'utf8'),
    },
  });
}
