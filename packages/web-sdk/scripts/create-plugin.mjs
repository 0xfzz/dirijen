import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '@dirijen/platform/config';
import { DEFAULT_PLUGIN_API_RANGE } from '../src/contracts/version.ts';
import { readPackageJsonResult, readPluginManifestResult } from '../src/plugins/manifest-reader.ts';
import { SLUG_ID_RE } from '../src/shared/manifest-validation.ts';
import {
  displayNameFor,
  parseScaffoldArgs,
  renderTemplate,
  slugifyId,
  writeFileIfAbsent,
} from './scaffold-shared.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const TEMPLATE = resolve(HERE, '..', 'template');
const SDK_ROOT = resolve(HERE, '..');

async function readWorkspacePackage(repoRoot, relativePath) {
  const result = await readPackageJsonResult(resolve(repoRoot, relativePath));
  if (result.pkg === null) throw new Error(`cannot read package manifest at ${relativePath}/package.json`);
  return result.pkg;
}

function rangeOf(value, fallback = '*') {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const trimmed = value.trim();
  return /^[\^~<>=*]/.test(trimmed) ? trimmed : `^${trimmed}`;
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

async function targetExists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Stage and prevalidate a plugin before changing a new target. Existing
 * targets retain merge/write-if-absent behavior after the same validation.
 */
export async function scaffoldPlugin({
  rawName,
  explicitDir,
  cwd = process.cwd(),
  repoRoot = REPO_ROOT,
  template = TEMPLATE,
  log = console.log,
}) {
  const id = slugifyId(rawName, 'my-plugin');
  if (!SLUG_ID_RE.test(id)) throw new Error(`invalid plugin id '${id}'`);
  const displayName = displayNameFor(rawName, 'My Plugin');
  const target = resolve(cwd, explicitDir ?? join('plugins', id));

  const [rootPkg, webSdkPkg, webPkg] = await Promise.all([
    readWorkspacePackage(repoRoot, '.'),
    readWorkspacePackage(repoRoot, 'packages/web-sdk'),
    readWorkspacePackage(repoRoot, 'packages/web'),
  ]);
  /**
   * Inside this repository the SDK resolves as a workspace package by version. Anywhere else the package is
   * not published, so the plugin links the SDK folder of the host that ran this scaffold (build and types);
   * at runtime the host supplies the SDK to every plugin, which is why the peer entry is optional.
   */
  const insideRepo = !relative(repoRoot, target).startsWith('..');
  const webSdkRange = rangeOf(webSdkPkg.version);
  const values = {
    name: id,
    id,
    displayName,
    apiVersion: DEFAULT_PLUGIN_API_RANGE,
    packageVersion: APP_VERSION,
    bunEngine: webSdkPkg.engines?.bun ?? rootPkg.engines?.bun ?? '*',
    webSdkRange,
    webSdkDev: insideRepo ? webSdkRange : `link:${SDK_ROOT}`,
    reactRange: rangeOf(webPkg.dependencies?.react),
    reactDomRange: rangeOf(webPkg.dependencies?.['react-dom']),
    typesBunRange: rangeOf(rootPkg.devDependencies?.['@types/bun'] ?? webPkg.devDependencies?.['@types/bun']),
    typescriptRange: rangeOf(webPkg.devDependencies?.typescript ?? rootPkg.devDependencies?.typescript),
  };

  const renderedFiles = [];
  for (const source of await walk(template)) {
    const rel = source.slice(template.length + 1);
    const destinationRel = rel.replace(/\.tmpl$/, '');
    const raw = await readFile(source, 'utf8');
    renderedFiles.push({ destinationRel, contents: renderTemplate(raw, values) });
  }

  const exists = await targetExists(target);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, `.${basename(target)}.scaffold-`));
  let promoted = false;
  try {
    for (const file of renderedFiles) {
      await writeFileIfAbsent(join(stage, file.destinationRel), file.contents);
    }
    const result = await readPluginManifestResult(stage);
    if (result.manifest === null || result.manifest.id !== id) {
      const detail = result.diagnostics.map((d) => d.reason ?? d.kind).join('; ');
      throw new Error(`scaffold produced an invalid plugin manifest${detail ? `: ${detail}` : ''}`);
    }

    if (exists) {
      for (const file of renderedFiles) {
        await writeFileIfAbsent(join(target, file.destinationRel), file.contents);
      }
    } else {
      // Same-filesystem rename publishes a complete new tree at once. If a
      // target appears concurrently, the error leaves that external tree alone.
      await rename(stage, target);
      promoted = true;
    }
  } finally {
    if (!promoted) await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
  log(`created plugin at ${target}`);
  return { id, target, created: !exists };
}

if (import.meta.main) {
  const { name: rawName, dir: explicitDir } = parseScaffoldArgs(process.argv.slice(2));
  await scaffoldPlugin({ rawName, explicitDir });
}
