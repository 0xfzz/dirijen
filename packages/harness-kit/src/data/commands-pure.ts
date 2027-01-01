/**
 * Pure offline discovery of slash commands and skills from directories.
 *
 * Accepts an injected filesystem port so callers, tests, and formal models can
 * supply virtual directories without touching the host filesystem.
 */
import { type Command, validCommands } from '@dirijen/protocol/adapter';
import { joinPath } from './path.ts';

export interface CommandDirectorySource {
  readonly dir: string;
  readonly kind: 'skills' | 'markdown';
  /** Optional prefix prepended to discovered names (e.g. `'skill:'`). */
  readonly prefix?: string;
}

export interface CommandDirEntry {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface CommandFsPort {
  readDir(path: string): Promise<readonly CommandDirEntry[]>;
  readFile(path: string): Promise<string>;
}

interface FrontmatterSummary {
  name?: string;
  description?: string;
  hint?: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Extract lightweight `name`, `description`, and `argument-hint`/`hint` fields
 * from optional YAML frontmatter, falling back to the first non-heading line.
 */
export function parseCommandMarkdownSummary(content: string): FrontmatterSummary {
  const normalized = content.replace(/\r\n/g, '\n');
  let body = normalized;
  const summary: FrontmatterSummary = {};

  if (normalized.startsWith('---\n')) {
    const end = normalized.indexOf('\n---', 4);
    if (end !== -1) {
      const frontmatter = normalized.slice(4, end);
      body = normalized.slice(end + 4);
      for (const line of frontmatter.split('\n')) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const rawVal = line.slice(colon + 1).trim();
        if (!rawVal || rawVal === '|' || rawVal === '>') continue;
        const val = unquote(rawVal);
        if (!val) continue;
        if (key === 'name') summary.name = val;
        else if (key === 'description') summary.description = val;
        else if (key === 'argument-hint' || key === 'hint') summary.hint = val;
      }
    }
  }

  if (!summary.description) {
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed === '---') continue;
      summary.description = trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
      break;
    }
  }

  return summary;
}

async function safeReadDir(fs: CommandFsPort, dir: string): Promise<readonly CommandDirEntry[]> {
  try {
    const entries = await fs.readDir(dir);
    return [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}

async function safeReadText(fs: CommandFsPort, filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath);
  } catch {
    return undefined;
  }
}

async function scanSkillsDir(fs: CommandFsPort, source: CommandDirectorySource): Promise<Command[]> {
  const entries = await safeReadDir(fs, source.dir);
  const found: Command[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const content = await safeReadText(fs, joinPath(source.dir, entry.name, 'SKILL.md'));
    if (content === undefined) continue;
    const meta = parseCommandMarkdownSummary(content);
    const rawName = (meta.name ?? entry.name).trim();
    if (!rawName) continue;
    const name = source.prefix ? `${source.prefix}${rawName}` : rawName;
    found.push({
      name,
      description: meta.description ?? '',
      ...(meta.hint ? { input: { hint: meta.hint } } : {}),
    });
  }
  return found;
}

async function scanMarkdownDir(
  fs: CommandFsPort,
  source: CommandDirectorySource,
  namespace?: string,
): Promise<Command[]> {
  const dir = namespace ? joinPath(source.dir, namespace) : source.dir;
  const entries = await safeReadDir(fs, dir);
  const found: Command[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && !namespace) {
      found.push(...(await scanMarkdownDir(fs, source, entry.name)));
      continue;
    }
    if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith('.md')) continue;
    const content = await safeReadText(fs, joinPath(dir, entry.name));
    if (content === undefined) continue;
    const stem = entry.name.slice(0, -3).trim();
    if (!stem) continue;
    const meta = parseCommandMarkdownSummary(content);
    const rawName = namespace ? `${namespace}:${stem}` : stem;
    const name = source.prefix ? `${source.prefix}${rawName}` : rawName;
    found.push({
      name,
      description: meta.description ?? '',
      ...(meta.hint ? { input: { hint: meta.hint } } : {}),
    });
  }
  return found;
}

/**
 * Scan all configured `sources` through an injected FS port and merge optional
 * `builtIn` commands, deduplicating by `name` (first-seen wins).
 */
export async function discoverCommandsWithFs(
  sources: readonly CommandDirectorySource[],
  builtIn: readonly Command[],
  fs: CommandFsPort,
): Promise<Command[]> {
  const scanned = await Promise.all(
    sources.map((source) =>
      source.kind === 'skills' ? scanSkillsDir(fs, source) : scanMarkdownDir(fs, source),
    ),
  );
  const byName = new Map<string, Command>();
  for (const list of [...scanned, builtIn]) {
    for (const cmd of validCommands(list)) {
      if (!byName.has(cmd.name)) byName.set(cmd.name, cmd);
    }
  }
  return [...byName.values()];
}
