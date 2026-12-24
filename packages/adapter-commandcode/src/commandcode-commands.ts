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
import { readdir, stat } from '@dirijen/platform/fs';
import type { Command } from '@dirijen/protocol/adapter';

async function hasSkillFile(dir: string): Promise<boolean> {
  try {
    return (await stat(join(dir, 'SKILL.md'))).isFile();
  } catch {
    return false;
  }
}

async function skillSources(root: string, prefix: string, depth = 0): Promise<CommandDirectorySource[]> {
  if (depth > 10) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const parents = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(root, entry.name);
    if (await hasSkillFile(child)) parents.add(root);
    for (const source of await skillSources(child, prefix, depth + 1)) parents.add(source.dir);
  }
  return [...parents].map((dir) => ({ dir, kind: 'skills' as const, prefix }));
}

export async function listCommandCodeCommands(
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<Command[]> {
  const home = resolveHomeDir(opts.env);
  const sources: CommandDirectorySource[] = [];
  if (opts.cwd) {
    sources.push({ dir: join(opts.cwd, '.commandcode', 'commands'), kind: 'markdown' });
    sources.push(...(await skillSources(join(opts.cwd, '.commandcode', 'skills'), 'skill:')));
    sources.push(...(await skillSources(join(opts.cwd, '.agents', 'skills'), 'skill:')));
  }
  sources.push({ dir: join(home, '.commandcode', 'commands'), kind: 'markdown' });
  sources.push(...(await skillSources(join(home, '.commandcode', 'skills'), 'skill:')));
  sources.push(...(await skillSources(join(home, '.agents', 'skills'), 'skill:')));
  return discoverCommandsFromSources(sources);
}
