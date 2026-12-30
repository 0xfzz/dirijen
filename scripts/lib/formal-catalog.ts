/**
 * `FORMAL.md` states how many formal models exist and names them per package.
 * Those claims are compared with the files so adding a model cannot leave them behind.
 */
import type { DocsFinding } from './docs-scan.ts';

const TOTAL_CLAIM = /\*\*(\d+) models\*\*|\((\d+) total\)/g;
const CATALOG_ENTRY = /^- `((?:packages|plugins)\/[^`/]+)` \((\d+)\):(.*)$/;
const CATALOG_HEADING = '## Model catalog';
const MODEL_PATH = /^((?:packages|plugins)\/[^/]+)\/formal\/(.+)\.tla\.ts$/;

function modelsByPackage(modelPaths: readonly string[]): Map<string, Set<string>> {
  const packages = new Map<string, Set<string>>();
  for (const path of modelPaths) {
    const [, pkg, name] = MODEL_PATH.exec(path) ?? [];
    if (pkg === undefined || name === undefined) continue;
    packages.set(pkg, (packages.get(pkg) ?? new Set()).add(name));
  }
  return packages;
}

/** `modelPaths` are repo-relative posix paths of every model file. */
export function scanFormalCatalog(
  docPath: string,
  markdown: string,
  modelPaths: readonly string[],
): DocsFinding[] {
  const findings: DocsFinding[] = [];
  const report = (line: number, detail: string): void => {
    findings.push({ rule: 'formal-count', file: docPath, line, detail });
  };
  const unlisted = modelsByPackage(modelPaths);
  const lines = markdown.split('\n');

  for (const [index, text] of lines.entries()) {
    const line = index + 1;
    for (const claim of text.matchAll(TOTAL_CLAIM)) {
      const total = Number(claim[1] ?? claim[2]);
      if (total !== modelPaths.length) report(line, `claims ${total} models; found ${modelPaths.length}`);
    }
    const [, pkg, count, list] = CATALOG_ENTRY.exec(text) ?? [];
    if (pkg === undefined || list === undefined) continue;
    const actual = unlisted.get(pkg) ?? new Set<string>();
    unlisted.delete(pkg);
    const named = new Set([...list.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''));
    if (Number(count) !== actual.size) report(line, `${pkg} claims ${count} models; found ${actual.size}`);
    const missing = [...actual].filter((name) => !named.has(name)).sort();
    if (missing.length > 0) report(line, `${pkg} does not list: ${missing.join(', ')}`);
    const unknown = [...named].filter((name) => !actual.has(name)).sort();
    if (unknown.length > 0) report(line, `${pkg} lists models that do not exist: ${unknown.join(', ')}`);
  }

  const heading = lines.indexOf(CATALOG_HEADING) + 1;
  for (const pkg of [...unlisted.keys()].sort()) {
    report(Math.max(heading, 1), `${pkg} has models but no catalog entry`);
  }
  return findings;
}
