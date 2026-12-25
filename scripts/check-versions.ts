/**
 * Workspace SemVer and publish-safe internal dependency guard.
 *
 * Checks:
 *   1. Root and every workspace manifest declares a valid SemVer `version`.
 *   2. No internal `@dirijen/*` or `@dirijen-plugins/*` dependency in
 *      `dependencies` or `devDependencies` uses bare `"*"` (use `"workspace:^"`
 *      so `bun publish` rewrites it to a real SemVer range).
 *   3. Adapter descriptors in `packages/adapter-*` expose the exact `version`
 *      declared in their own `package.json` instead of drifting literals.
 *
 * Usage:
 *   bun scripts/check-versions.ts
 *   bun scripts/check-versions.ts --self-test
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const INTERNAL_PREFIXES = ['@dirijen/', '@dirijen-plugins/'] as const;

export interface ManifestSnapshot {
  readonly file: string;
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export interface VersionFinding {
  readonly file: string;
  readonly message: string;
}

function isInternalPackage(name: string): boolean {
  return INTERNAL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function findBareInternalDeps(
  file: string,
  field: 'dependencies' | 'devDependencies',
  deps: Readonly<Record<string, string>>,
): VersionFinding[] {
  const findings: VersionFinding[] = [];
  for (const [dep, spec] of Object.entries(deps)) {
    if (isInternalPackage(dep) && spec === '*') {
      findings.push({
        file,
        message: `${field}.${dep} uses bare "*" (use "workspace:^" for publish safety)`,
      });
    }
  }
  return findings;
}

export function auditManifestVersions(manifests: readonly ManifestSnapshot[]): VersionFinding[] {
  const findings: VersionFinding[] = [];
  for (const manifest of manifests) {
    if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
      findings.push({
        file: manifest.file,
        message: `invalid or missing SemVer version "${manifest.version ?? ''}"`,
      });
    }
    findings.push(...findBareInternalDeps(manifest.file, 'dependencies', manifest.dependencies ?? {}));
    findings.push(...findBareInternalDeps(manifest.file, 'devDependencies', manifest.devDependencies ?? {}));
  }
  return findings;
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${path} must be a JSON object`);
  }
  return raw as Record<string, unknown>;
}

function stringMap(raw: unknown): Readonly<Record<string, string>> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function toManifestSnapshot(file: string, raw: Record<string, unknown>): ManifestSnapshot {
  return {
    file,
    name: typeof raw['name'] === 'string' ? raw['name'] : undefined,
    version: typeof raw['version'] === 'string' ? raw['version'] : undefined,
    dependencies: stringMap(raw['dependencies']),
    devDependencies: stringMap(raw['devDependencies']),
  };
}

async function readOptionalManifest(rel: string): Promise<ManifestSnapshot | null> {
  try {
    return toManifestSnapshot(rel, await readJsonObject(join(ROOT, rel)));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function loadManifests(): Promise<ManifestSnapshot[]> {
  const manifests: ManifestSnapshot[] = [
    toManifestSnapshot('package.json', await readJsonObject(join(ROOT, 'package.json'))),
  ];
  for (const parent of ['packages', 'plugins']) {
    const entries = await readdir(join(ROOT, parent), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const snapshot = await readOptionalManifest(`${parent}/${entry.name}/package.json`);
      if (snapshot !== null) manifests.push(snapshot);
    }
  }
  return manifests;
}

async function checkAdapterDescriptorVersions(): Promise<VersionFinding[]> {
  const findings: VersionFinding[] = [];
  const entries = await readdir(join(ROOT, 'packages'), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith('adapter-') || entry.name === 'adapter-example') {
      continue;
    }
    const descPath = join(ROOT, 'packages', entry.name, 'src', 'descriptor.ts');
    let content: string;
    try {
      content = await readFile(descPath, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (/\bversion\s*:\s*['"]\d+\.\d+\.\d+/.test(content)) {
      findings.push({
        file: `packages/${entry.name}/src/descriptor.ts`,
        message: 'hardcodes a SemVer literal; import pkg from ../package.json instead',
      });
    }
  }
  return findings;
}

function runSelfTest(): void {
  const assert = (cond: unknown, msg: string): void => {
    if (!cond) throw new Error(`versions self-test failed: ${msg}`);
  };
  const clean: ManifestSnapshot[] = [
    {
      file: 'packages/a/package.json',
      version: '0.2.0',
      dependencies: { '@dirijen/protocol': 'workspace:^' },
    },
  ];
  assert(auditManifestVersions(clean).length === 0, 'valid SemVer and workspace:^ should pass');

  const badStar = auditManifestVersions([
    {
      file: 'packages/a/package.json',
      version: '0.2.0',
      dependencies: { '@dirijen/protocol': '*' },
    },
  ]);
  assert(
    badStar.some((f) => f.message.includes('bare "*"')),
    'bare internal "*" dependency should fail',
  );

  const badVer = auditManifestVersions([{ file: 'packages/a/package.json', version: 'next' }]);
  assert(
    badVer.some((f) => f.message.includes('invalid or missing SemVer')),
    'invalid SemVer should fail',
  );

  console.log('Versions self-test OK: SemVer validation and bare "*" internal deps are detected.');
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const manifests = await loadManifests();
  const findings = [...auditManifestVersions(manifests), ...(await checkAdapterDescriptorVersions())];
  if (findings.length > 0) {
    console.error('Version / publish-safety violations:\n');
    for (const f of findings) {
      console.error(`  - ${f.file}: ${f.message}`);
    }
    process.exit(1);
  }
  console.log(`Versions OK: ${manifests.length} manifests valid; 0 bare "*" internal deps; adapters synced.`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
