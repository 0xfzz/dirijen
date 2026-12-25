/**
 * Pure offline discovery of slash commands and skills from directories.
 *
 * Scans skill folders (`<dir>/<name>/SKILL.md`) and markdown command folders
 * (`<dir>/*.md` or `<dir>/<namespace>/*.md`) into `Command[]` using a uniform
 * `CommandDirectorySource` spec. The scanning rules live in `commands-pure.ts`
 * over an injected filesystem port; this module adds the default host FS binding.
 */
import { readdir, readFile } from '@dirijen/platform/fs';
import type { Command } from '@dirijen/protocol/adapter';
import {
  type CommandDirEntry,
  type CommandDirectorySource,
  type CommandFsPort,
  discoverCommandsWithFs,
} from './commands-pure.ts';

export {
  type CommandDirEntry,
  type CommandDirectorySource,
  type CommandFsPort,
  parseCommandMarkdownSummary,
} from './commands-pure.ts';

/** Structural FS shapes accepted as an injected command-discovery source. */
export interface CommandFsLike {
  readDir?: (dir: string) => Promise<readonly CommandDirEntry[]>;
  readFile?: (path: string, encoding?: string) => Promise<string | Uint8Array>;
  readdir?: (path: string, options: { withFileTypes: true }) => Promise<readonly CommandDirEntry[]>;
  list?: (path: string) => Promise<string[]>;
  read?: (path: string) => Promise<string>;
}

export interface CommandDiscoveryOptions {
  /** Inject a command FS port, an AdapterCtx FileSystem, or a legacy read/list port. */
  fs?: CommandFsLike | undefined;
  /** Inject an AdapterCtx (or any object exposing `fs`). */
  ctx?: { readonly fs?: CommandFsLike | undefined } | undefined;
}

const hostCommandFs: CommandFsPort = {
  readDir: async (dir): Promise<readonly CommandDirEntry[]> => readdir(dir, { withFileTypes: true }),
  readFile: (filePath) => readFile(filePath, 'utf8'),
};

function commandFsPortFrom(input: CommandFsLike): CommandFsPort | undefined {
  const { readDir, readdir: readDirWithTypes, readFile: read, list, read: readText } = input;
  if (typeof readDir === 'function' && typeof read === 'function') {
    return {
      readDir: (dir) => readDir.call(input, dir),
      readFile: async (path) => String(await read.call(input, path)),
    };
  }
  if (typeof readDirWithTypes === 'function' && typeof read === 'function') {
    return {
      readDir: (dir) => readDirWithTypes.call(input, dir, { withFileTypes: true }),
      readFile: async (path) => {
        const text = await read.call(input, path, 'utf8');
        return typeof text === 'string' ? text : new TextDecoder().decode(text);
      },
    };
  }
  if (typeof list === 'function' && typeof readText === 'function') {
    return {
      // Legacy `list` exposes names without types; treating each as both lets
      // the pure scanner probe files/directories safely (missing reads skip).
      readDir: async (dir) =>
        (await list.call(input, dir)).map(
          (name): CommandDirEntry => ({
            name,
            isDirectory: () => true,
            isFile: () => true,
            isSymbolicLink: () => false,
          }),
        ),
      readFile: (path) => readText.call(input, path),
    };
  }
  return undefined;
}

/**
 * Scan all configured `sources` in priority order and merge optional `builtIn`
 * commands, deduplicating by `name` (first-seen wins). Pass `opts.fs` or
 * `opts.ctx` to run against a virtual filesystem without touching the host.
 */
export async function discoverCommandsFromSources(
  sources: readonly CommandDirectorySource[],
  builtIn: readonly Command[] = [],
  opts: CommandDiscoveryOptions = {},
): Promise<Command[]> {
  const injected = opts.fs ?? opts.ctx?.fs;
  if (injected === undefined) return discoverCommandsWithFs(sources, builtIn, hostCommandFs);
  const port = commandFsPortFrom(injected);
  if (port === undefined) {
    throw new Error('command discovery FS must expose readDir/readFile, readdir/readFile, or list/read');
  }
  return discoverCommandsWithFs(sources, builtIn, port);
}
