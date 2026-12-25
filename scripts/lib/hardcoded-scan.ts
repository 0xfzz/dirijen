/**
 * Core analyzer for the hardcoded-value guard.
 *
 * Detects literal web/dev ports and loopback URLs, semver literals, real home
 * paths, `.ansambel`/`.dirijen` state-root literals, and concrete workspace
 * adapter/plugin ids in production source.
 */

import { tokenize } from './tokenizer.ts';

export type HardcodedRule = 'literal-port' | 'semver-literal' | 'home-path' | 'state-root' | 'concrete-id';

export interface HardcodedFinding {
  readonly rule: HardcodedRule;
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

export interface WorkspaceIdentityEntry {
  readonly id: string;
  /** Repo-relative package/plugin directory, e.g. `packages/adapter-claude`. */
  readonly dir: string;
}

export interface WorkspaceIdentity {
  readonly adapters: readonly WorkspaceIdentityEntry[];
  readonly plugins: readonly WorkspaceIdentityEntry[];
}

/** Known literal ports that must come from shared config/CLI options. */
const KNOWN_PORTS = new Set(['8788', '8792', '8787']);
const LOOPBACK_URL_PATTERN = /\b(?:localhost|127\.0\.0\.1):(\d{2,5})\b/gi;
const SEMVER_LITERAL_PATTERN =
  /^(?:\^|~|>=|<=|>|<|=)?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HOME_PATH_PATTERNS = [
  /\/home\/([A-Za-z0-9._-]+)/g,
  /\/Users\/([A-Za-z0-9._-]+)/g,
  /[A-Za-z]:[\\/]Users[\\/]([A-Za-z0-9._-]+)/g,
] as const;
const STATE_ROOT_PATTERN = /(?<![A-Za-z0-9_.-])\.(ansambel|dirijen)(?![A-Za-z0-9_-])/g;
const ALLOWED_HOME_NAMES = new Set(['user', 'example', 'Shared']);
const EXCLUDED_DIRECTORY_PATTERN =
  /(?:^|\/)(?:node_modules|dist|coverage|test|tests|bench|benches|docs|examples|formal|fixtures|__fixtures__|\.state|\.git)(?:\/|$)/;
const EXCLUDED_FILE_PATTERN = /\.(?:test|spec)\./;
const FIXTURE_FILE_PATTERN = /(?:^|\/)[^/]*[-.]fixtures\.[^/]+$/;

/**
 * Explicit config modules allowed to own canonical literals. Docs, manifests,
 * and fixtures are excluded by path rules instead of being listed here.
 */
export const HARDCODED_CONFIG_ALLOWLIST = new Set([
  'packages/platform/src/config.ts',
  'packages/protocol/src/contract/version.ts',
  'packages/web-sdk/src/contracts/version.ts',
  'packages/web/src/server/plugins/host-resources.ts',
]);

export function isHardcodedCandidateFile(rawFile: string): boolean {
  const file = rawFile.replace(/\\/g, '/');
  if (EXCLUDED_DIRECTORY_PATTERN.test(file)) return false;
  if (EXCLUDED_FILE_PATTERN.test(file)) return false;
  if (FIXTURE_FILE_PATTERN.test(file)) return false;
  return true;
}

function isOwnDescriptor(file: string, entry: WorkspaceIdentityEntry, kind: 'adapter' | 'plugin'): boolean {
  if (kind === 'adapter') {
    return file === `${entry.dir}/src/descriptor.ts`;
  }
  return file === `${entry.dir}/src/shared.ts`;
}

function isManifestDescriptorFile(file: string): boolean {
  return /(?:^|\/)(?:dirijen\.(?:plugin|adapter)\.json|package\.json)$/.test(file);
}

function scanStringText(file: string, line: number, value: string, findings: HardcodedFinding[]): void {
  const trimmed = value.trim();
  if (KNOWN_PORTS.has(trimmed) && !/\b(?:localhost|127\.0\.0\.1):/i.test(trimmed)) {
    findings.push({ rule: 'literal-port', file, line, detail: `port:${trimmed}` });
  }
  LOOPBACK_URL_PATTERN.lastIndex = 0;

  for (const match of value.matchAll(LOOPBACK_URL_PATTERN)) {
    findings.push({
      rule: 'literal-port',
      file,
      line,
      detail: match[0].toLowerCase(),
    });
  }

  if (SEMVER_LITERAL_PATTERN.test(trimmed)) {
    findings.push({ rule: 'semver-literal', file, line, detail: trimmed });
  }

  for (const pattern of HOME_PATH_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
      const name = match[1] ?? '';
      if (ALLOWED_HOME_NAMES.has(name)) continue;
      findings.push({
        rule: 'home-path',
        file,
        line,
        detail: `${match[0].slice(0, match[0].length - name.length)}<user>`,
      });
    }
  }

  STATE_ROOT_PATTERN.lastIndex = 0;
  for (const match of value.matchAll(STATE_ROOT_PATTERN)) {
    findings.push({
      rule: 'state-root',
      file,
      line,
      detail: `.${match[1]}`,
    });
  }
}

function scanConcreteId(
  file: string,
  line: number,
  value: string,
  identity: WorkspaceIdentity,
  findings: HardcodedFinding[],
): void {
  if (isManifestDescriptorFile(file)) return;
  for (const adapter of identity.adapters) {
    if (value !== adapter.id) continue;
    if (isOwnDescriptor(file, adapter, 'adapter')) continue;
    findings.push({ rule: 'concrete-id', file, line, detail: `adapter:${adapter.id}` });
  }
  for (const plugin of identity.plugins) {
    if (value !== plugin.id) continue;
    if (isOwnDescriptor(file, plugin, 'plugin')) continue;
    findings.push({ rule: 'concrete-id', file, line, detail: `plugin:${plugin.id}` });
  }
}

export function scanHardcodedFiles(
  files: Readonly<Record<string, string>>,
  identity: WorkspaceIdentity = { adapters: [], plugins: [] },
): HardcodedFinding[] {
  const findings: HardcodedFinding[] = [];
  for (const [rawFile, rawSource] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = rawFile.replace(/\\/g, '/');
    if (!isHardcodedCandidateFile(file)) continue;
    if (HARDCODED_CONFIG_ALLOWLIST.has(file)) continue;
    const tokens = tokenize(rawSource);
    for (const token of tokens) {
      if (token.kind === 'string' && token.value !== undefined) {
        scanStringText(file, token.line, token.value, findings);
        scanConcreteId(file, token.line, token.value, identity, findings);
        continue;
      }
      if (token.kind === 'number') {
        const value = token.text;
        if (KNOWN_PORTS.has(value)) {
          findings.push({ rule: 'literal-port', file, line: token.line, detail: `port:${value}` });
        }
        continue;
      }
      if (token.kind === 'template') {
        const raw = token.text.replace(/^T:/, '');
        const value = raw.slice(1, -1);
        scanStringText(file, token.line, value, findings);
        if (!value.includes('${')) scanConcreteId(file, token.line, value, identity, findings);
      }
    }
  }
  return findings.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.detail.localeCompare(b.detail),
  );
}
