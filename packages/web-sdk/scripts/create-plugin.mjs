import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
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

async function readWorkspacePackage(relativePath) {
  const result = await readPackageJsonResult(resolve(REPO_ROOT, relativePath));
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

const { name: rawName, dir: explicitDir } = parseScaffoldArgs(process.argv.slice(2));
const id = slugifyId(rawName, 'my-plugin');
if (!SLUG_ID_RE.test(id)) throw new Error(`invalid plugin id '${id}'`);
const displayName = displayNameFor(rawName, 'My Plugin');
const target = resolve(process.cwd(), explicitDir ?? join('plugins', id));

const [rootPkg, webSdkPkg, webPkg] = await Promise.all([
  readWorkspacePackage('.'),
  readWorkspacePackage('packages/web-sdk'),
  readWorkspacePackage('packages/web'),
]);

const values = {
  name: id,
  id,
  displayName,
  apiVersion: DEFAULT_PLUGIN_API_RANGE,
  packageVersion: APP_VERSION,
  bunEngine: webSdkPkg.engines?.bun ?? rootPkg.engines?.bun ?? '*',
  webSdkRange: rangeOf(webSdkPkg.version),
  reactRange: rangeOf(webPkg.dependencies?.react),
  reactDomRange: rangeOf(webPkg.dependencies?.['react-dom']),
  typesBunRange: rangeOf(rootPkg.devDependencies?.['@types/bun'] ?? webPkg.devDependencies?.['@types/bun']),
  typescriptRange: rangeOf(webPkg.devDependencies?.typescript ?? rootPkg.devDependencies?.typescript),
};

let createdManifest = false;
for (const source of await walk(TEMPLATE)) {
  const rel = source.slice(TEMPLATE.length + 1);
  const destinationRel = rel.replace(/\.tmpl$/, '');
  const raw = await readFile(source, 'utf8');
  const rendered = renderTemplate(raw, values);
  const created = await writeFileIfAbsent(join(target, destinationRel), rendered);
  if (created && destinationRel === 'package.json') createdManifest = true;
}

if (createdManifest) {
  const result = await readPluginManifestResult(target);
  if (result.manifest === null || result.manifest.id !== id) {
    const detail = result.diagnostics.map((d) => d.reason ?? d.kind).join('; ');
    throw new Error(`scaffold produced an invalid plugin manifest${detail ? `: ${detail}` : ''}`);
  }
}
console.log(`created plugin at ${target}`);
