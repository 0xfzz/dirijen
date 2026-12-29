/**
 * Approval gate for code the host did not ship.
 *
 * Plugin and adapter entries are `import()`ed into the host process, so loading one
 * grants it everything the host can do; capability lists cannot restrain it. Packages
 * outside the trusted roots (bundled resources and the operator's own state dir) are
 * pinned by content hash: they load only once approved, and again after any change.
 *
 * Trust is decided by location, never by discovery tier: tiers can be steered by
 * environment variables, which a `.env` file in an agent-writable workspace can set.
 *
 * A pin covers the package folder itself, not modules it imports from outside it.
 */

import { readJsonFile, sha256Hex, writeJsonAtomic } from '@dirijen/platform';
import { legacyStateDirs } from '@dirijen/platform/env';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { isPathInside } from './files/fs-safety.ts';
import { type HostResourceOptions, resolveHostResources } from './plugins/host-resources.ts';

export const CODE_TRUST_FILE = 'code-trust.json';
const MAX_PINNED_FILES = 20_000;
const MAX_PINNED_BYTES = 200 * 1024 * 1024;

export interface CodeTrust {
  /** Throws {@link UntrustedCodeError} unless the package at `root` may be imported. */
  assertTrusted(root: string): Promise<void>;
}

export class UntrustedCodeError extends Error {
  constructor(root: string, reason: string) {
    super(
      `local code at ${root} is not approved (${reason}); review it, then restart once with --trust-local-code`,
    );
    this.name = 'UntrustedCodeError';
  }
}

/** For embedders that vet their own plugin and adapter sources. */
export const TRUST_ALL_CODE: CodeTrust = { assertTrusted: () => Promise.resolve() };

interface PinBudget {
  files: number;
  bytes: number;
}

/** One unambiguous line per file under `dir`: kind, name, and content hash or link target. */
async function describeTree(
  dir: string,
  prefix: string,
  budget: PinBudget,
  fs: FileSystem,
): Promise<string[]> {
  const lines: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name === '.git') continue;
    const path = `${dir}/${entry.name}`;
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      lines.push(...(await describeTree(path, `${name}/`, budget, fs)));
      continue;
    }
    budget.files += 1;
    if (entry.isSymbolicLink()) {
      // Pin where the link points; following it could leave the package.
      lines.push(JSON.stringify(['link', name, await fs.realpath(path).catch(() => 'broken')]));
    } else {
      const content = await fs.readFile(path);
      budget.bytes += content.byteLength;
      lines.push(JSON.stringify(['file', name, sha256Hex(content)]));
    }
    if (budget.files > MAX_PINNED_FILES || budget.bytes > MAX_PINNED_BYTES) {
      throw new Error('package is too large to pin; move it into its own folder');
    }
  }
  return lines;
}

/** Content digest of every file under `root` (names and bytes; `.git` excluded). */
export async function digestPackage(root: string, fs: FileSystem = nodeFileSystem): Promise<string> {
  const lines = await describeTree(root, '', { files: 0, bytes: 0 }, fs);
  return sha256Hex(lines.join('\n'));
}

function decodePins(raw: unknown): Map<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return new Map();
  return new Map(Object.entries(raw).filter((pin): pin is [string, string] => typeof pin[1] === 'string'));
}

/**
 * The host's bundled resources and the operator's state dirs. Environment
 * overrides are ignored on purpose; `explicit` carries composition-root choices.
 */
export async function hostOwnedRoots(
  homeDir: string,
  explicit: HostResourceOptions = {},
  fs: FileSystem = nodeFileSystem,
): Promise<string[]> {
  const bundled = await resolveHostResources({ ...explicit, env: {} }, fs);
  return [
    ...legacyStateDirs({ homeDir, env: {} }),
    ...(bundled.pluginsDir !== null ? [bundled.pluginsDir] : []),
    ...bundled.adapterDirs,
  ];
}

export interface LocalCodeTrustOptions {
  /** Directories whose packages the host or the operator already owns. */
  readonly trustedRoots: readonly string[];
  /** Where approvals are persisted; keep it outside any workspace. */
  readonly storePath: string;
  /** Record the current digest of each package as it is loaded. */
  readonly approve: boolean;
  readonly fs?: FileSystem;
}

export async function createLocalCodeTrust(options: LocalCodeTrustOptions): Promise<CodeTrust> {
  const fs = options.fs ?? nodeFileSystem;
  const canonical = (path: string): Promise<string> => fs.realpath(path).catch(() => path);
  const trustedRoots = await Promise.all(options.trustedRoots.map(canonical));
  // A missing or unreadable store approves nothing.
  const pins = await readJsonFile(options.storePath, undefined, fs).then(decodePins, () => decodePins(null));
  let writes: Promise<void> = Promise.resolve();

  return {
    async assertTrusted(root) {
      const real = await canonical(root);
      if (trustedRoots.some((trusted) => isPathInside(trusted, real))) return;
      const digest = await digestPackage(real, fs).catch((error: unknown) => {
        throw new UntrustedCodeError(real, error instanceof Error ? error.message : String(error));
      });
      const pinned = pins.get(real);
      if (pinned === digest) return;
      if (!options.approve) {
        throw new UntrustedCodeError(
          real,
          pinned === undefined ? 'never approved' : 'changed since approval',
        );
      }
      pins.set(real, digest);
      writes = writes.then(() => writeJsonAtomic(options.storePath, Object.fromEntries(pins), {}, fs));
      await writes;
    },
  };
}
