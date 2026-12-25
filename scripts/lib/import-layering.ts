/**
 * Core analyzer for the import layering / workspace cycle guard.
 * CLI, baseline file I/O, and self-test live in `scripts/check-import-layering.ts`.
 */

import { readFile } from 'node:fs/promises';
import { join, posix, relative } from 'node:path';
import { readDirectory, walkSourceFiles } from './repo-files.ts';
import { type SourceToken, tokenize } from './tokenizer.ts';

export interface WorkspacePackage {
  readonly name: string;
  /** Repo-relative posix directory, e.g. `packages/runtime`. */
  readonly dir: string;
  readonly kind: 'package' | 'plugin';
  readonly isAdapter: boolean;
}

export interface ImportEdge {
  readonly source: string;
  readonly target: string;
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
}

export type LayeringRule =
  | 'runtime-to-web'
  | 'web-sdk-to-web'
  | 'protocol-to-workspace'
  | 'adapter-to-plugin'
  | 'web-client-to-protocol';

export interface ForbiddenImport {
  readonly rule: LayeringRule;
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly source: string;
  readonly target: string;
}

export interface CycleFinding {
  /** Stable key: sorted package names joined by commas. */
  readonly key: string;
  readonly packages: readonly string[];
  readonly path: readonly string[];
}

export interface LayeringScanResult {
  readonly packages: readonly WorkspacePackage[];
  readonly edges: readonly ImportEdge[];
  readonly forbidden: readonly ForbiddenImport[];
  readonly cycles: readonly CycleFinding[];
}

export interface LayeringBaseline {
  readonly allowedForbidden?: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>
  >;
  readonly allowedCycles?: readonly (readonly string[])[];
}

export interface LayeringComparison {
  readonly failures: readonly ForbiddenImport[];
  readonly newCycles: readonly CycleFinding[];
  readonly reducedEntries: number;
}

interface ExtractedImport {
  readonly specifier: string;
  readonly line: number;
}

function extractImports(tokens: readonly SourceToken[]): ExtractedImport[] {
  const imports: ExtractedImport[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.kind !== 'identifier') continue;
    const next = tokens[index + 1];
    if (token.text === 'from' && next?.kind === 'string' && next.value !== undefined) {
      imports.push({ specifier: next.value, line: next.line });
      continue;
    }
    if (token.text === 'import' && next?.kind === 'string' && next.value !== undefined) {
      imports.push({ specifier: next.value, line: next.line });
      continue;
    }
    if (token.text === 'import' && next?.text === '(') {
      const argument = tokens[index + 2];
      if (argument?.kind === 'string' && argument.value !== undefined) {
        imports.push({ specifier: argument.value, line: argument.line });
      }
      continue;
    }
    if (token.text === 'require' && next?.text === '(') {
      const argument = tokens[index + 2];
      if (argument?.kind === 'string' && argument.value !== undefined) {
        imports.push({ specifier: argument.value, line: argument.line });
      }
    }
  }
  return imports;
}

function packageForPath(
  file: string,
  packagesByDir: readonly WorkspacePackage[],
): WorkspacePackage | undefined {
  for (const pkg of packagesByDir) {
    if (file === pkg.dir || file.startsWith(`${pkg.dir}/`)) return pkg;
  }
  return undefined;
}

function resolvePackageSpecifier(
  file: string,
  specifier: string,
  packagesByName: ReadonlyMap<string, WorkspacePackage>,
  packagesByDir: readonly WorkspacePackage[],
): WorkspacePackage | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const base = specifier.startsWith('/') ? specifier : posix.resolve('/', posix.dirname(file), specifier);
    const resolved = base.replace(/^\/+/, '');
    return packageForPath(resolved, packagesByDir);
  }
  for (const [name, pkg] of packagesByName) {
    if (specifier === name || specifier.startsWith(`${name}/`)) return pkg;
  }
  return undefined;
}

function layeringRule(
  source: WorkspacePackage,
  target: WorkspacePackage,
  file: string,
): LayeringRule | undefined {
  if (
    source.dir === 'packages/runtime' &&
    (target.dir === 'packages/web-sdk' || target.dir === 'packages/web')
  ) {
    return 'runtime-to-web';
  }
  if (source.dir === 'packages/web-sdk' && target.dir === 'packages/web') return 'web-sdk-to-web';
  if (source.dir === 'packages/protocol') return 'protocol-to-workspace';
  if (source.isAdapter && target.kind === 'plugin') return 'adapter-to-plugin';
  if (file.startsWith('packages/web/src/client/') && target.dir === 'packages/protocol') {
    return 'web-client-to-protocol';
  }
  return undefined;
}

function cycleKey(packages: readonly string[]): string {
  return [...packages].sort().join(',');
}

function findCyclePath(nodes: readonly string[], graph: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const allowed = new Set(nodes);
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (node: string): string[] | undefined => {
    state.set(node, 'visiting');
    stack.push(node);
    for (const nextNode of graph.get(node) ?? []) {
      if (!allowed.has(nextNode)) continue;
      if (state.get(nextNode) === 'visiting') {
        return [...stack.slice(stack.indexOf(nextNode)), nextNode];
      }
      if (state.get(nextNode) === undefined) {
        const found = visit(nextNode);
        if (found !== undefined) return found;
      }
    }
    stack.pop();
    state.set(node, 'done');
    return undefined;
  };
  for (const start of nodes) {
    if (state.get(start) !== undefined) continue;
    const found = visit(start);
    if (found !== undefined) return found;
  }
  const first = nodes[0];
  return first === undefined ? [...nodes] : [...nodes, first];
}

function findCycles(graph: ReadonlyMap<string, ReadonlySet<string>>): CycleFinding[] {
  const nodes = [...graph.keys()].sort();
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  const strongConnect = (node: string): void => {
    indices.set(node, nextIndex);
    lowLinks.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of graph.get(node) ?? []) {
      if (!graph.has(target)) continue;
      if (!indices.has(target)) {
        strongConnect(target);
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? 0, lowLinks.get(target) ?? 0));
      } else if (onStack.has(target)) {
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? 0, indices.get(target) ?? 0));
      }
    }
    if (lowLinks.get(node) === indices.get(node)) {
      const component: string[] = [];
      while (stack.length > 0) {
        const member = stack.pop();
        if (member === undefined) break;
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
      }
      if (component.length > 1) components.push(component);
    }
  };

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }

  return components
    .map((component) => {
      const packages = [...component].sort();
      return {
        key: cycleKey(packages),
        packages,
        path: findCyclePath(packages, graph),
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function scanImportLayering(
  packages: readonly WorkspacePackage[],
  files: Readonly<Record<string, string>>,
): LayeringScanResult {
  const packagesByDir = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  const packagesByName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const edges: ImportEdge[] = [];
  const forbidden: ForbiddenImport[] = [];
  const graph = new Map<string, Set<string>>();
  for (const pkg of packages) graph.set(pkg.name, new Set());

  for (const [rawFile, rawSource] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = rawFile.replace(/\\/g, '/');
    const sourcePkg = packageForPath(file, packagesByDir);
    if (sourcePkg === undefined) continue;
    const tokens = tokenize(rawSource);
    for (const found of extractImports(tokens)) {
      const targetPkg = resolvePackageSpecifier(file, found.specifier, packagesByName, packagesByDir);
      if (targetPkg === undefined || targetPkg.name === sourcePkg.name) continue;
      const edge: ImportEdge = {
        source: sourcePkg.name,
        target: targetPkg.name,
        file,
        line: found.line,
        specifier: found.specifier,
      };
      edges.push(edge);
      graph.get(sourcePkg.name)?.add(targetPkg.name);
      const rule = layeringRule(sourcePkg, targetPkg, file);
      if (rule !== undefined) {
        forbidden.push({
          rule,
          file,
          line: found.line,
          specifier: found.specifier,
          source: sourcePkg.name,
          target: targetPkg.name,
        });
      }
    }
  }

  forbidden.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.specifier.localeCompare(b.specifier),
  );
  edges.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.specifier.localeCompare(b.specifier) ||
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target),
  );
  return {
    packages,
    edges,
    forbidden,
    cycles: findCycles(graph),
  };
}

export function baselineFromScan(scan: LayeringScanResult): LayeringBaseline {
  const allowedForbidden: Record<string, Record<string, Record<string, number>>> = {};
  for (const finding of scan.forbidden) {
    const byFile = allowedForbidden[finding.rule] ?? {};
    const bySpecifier = byFile[finding.file] ?? {};
    const key = `${finding.specifier}\u0000${finding.target}`;
    bySpecifier[key] = (bySpecifier[key] ?? 0) + 1;
    byFile[finding.file] = bySpecifier;
    allowedForbidden[finding.rule] = byFile;
  }
  return {
    allowedForbidden,
    allowedCycles: scan.cycles.map((cycle) => [...cycle.packages].sort()),
  };
}

export function serializeBaseline(scan: LayeringScanResult): string {
  const baseline = baselineFromScan(scan);
  const outForbidden: Record<string, Record<string, Record<string, number>>> = {};
  for (const rule of Object.keys(baseline.allowedForbidden ?? {}).sort()) {
    const byFile = baseline.allowedForbidden?.[rule];
    if (byFile === undefined) continue;
    const fileOut: Record<string, Record<string, number>> = {};
    for (const file of Object.keys(byFile).sort()) {
      const byKey = byFile[file];
      if (byKey === undefined) continue;
      const keyOut: Record<string, number> = {};
      for (const key of Object.keys(byKey).sort()) keyOut[key.replace('\u0000', ' -> ')] = byKey[key] ?? 0;
      fileOut[file] = keyOut;
    }
    outForbidden[rule] = fileOut;
  }
  const allowedCycles = [...(baseline.allowedCycles ?? [])]
    .map((cycle) => [...cycle].sort())
    .sort((a, b) => a.join(',').localeCompare(b.join(',')));
  return `${JSON.stringify(
    {
      version: 1,
      note: 'Ratchet baseline of pre-existing import-layering violations and allowed workspace cycles. New entries fail; removals are tolerated.',
      allowedForbidden: outForbidden,
      allowedCycles,
    },
    null,
    2,
  )}\n`;
}

export function loadBaselineData(raw: unknown): LayeringBaseline {
  if (typeof raw !== 'object' || raw === null) throw new Error('baseline must be a JSON object');
  const record = raw as { allowedForbidden?: unknown; allowedCycles?: unknown };
  const allowedForbidden: Record<string, Record<string, Record<string, number>>> = {};
  if (typeof record.allowedForbidden === 'object' && record.allowedForbidden !== null) {
    for (const [rule, byFile] of Object.entries(
      record.allowedForbidden as Record<string, Record<string, Record<string, unknown>>>,
    )) {
      const fileOut: Record<string, Record<string, number>> = {};
      for (const [file, byKey] of Object.entries(byFile)) {
        const keyOut: Record<string, number> = {};
        for (const [readableKey, count] of Object.entries(byKey)) {
          const target = typeof count === 'number' && Number.isFinite(count) ? count : 0;
          const [specifier = '', targetName = ''] = readableKey.split(' -> ');
          keyOut[`${specifier}\u0000${targetName}`] = target;
        }
        fileOut[file] = keyOut;
      }
      allowedForbidden[rule] = fileOut;
    }
  }
  const allowedCycles = Array.isArray(record.allowedCycles)
    ? record.allowedCycles
        .filter((cycle): cycle is string[] => Array.isArray(cycle))
        .map((cycle) => cycle.filter((name): name is string => typeof name === 'string').sort())
    : [];
  return { allowedForbidden, allowedCycles };
}

export function compareWithBaseline(
  scan: LayeringScanResult,
  baseline: LayeringBaseline,
): LayeringComparison {
  const failures: ForbiddenImport[] = [];
  const counts = new Map<string, Map<string, Map<string, { count: number; sample: ForbiddenImport }>>>();
  for (const finding of scan.forbidden) {
    const key = `${finding.specifier}\u0000${finding.target}`;
    let byFile = counts.get(finding.rule);
    if (byFile === undefined) {
      byFile = new Map();
      counts.set(finding.rule, byFile);
    }
    let byKey = byFile.get(finding.file);
    if (byKey === undefined) {
      byKey = new Map();
      byFile.set(finding.file, byKey);
    }
    const existing = byKey.get(key);
    if (existing === undefined) byKey.set(key, { count: 1, sample: finding });
    else existing.count += 1;
  }
  for (const [rule, byFile] of counts) {
    for (const [file, byKey] of byFile) {
      for (const [key, entry] of byKey) {
        const allowed = baseline.allowedForbidden?.[rule]?.[file]?.[key] ?? 0;
        if (entry.count > allowed) failures.push(entry.sample);
      }
    }
  }
  failures.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.specifier.localeCompare(b.specifier),
  );

  const allowedCycleKeys = new Set((baseline.allowedCycles ?? []).map(cycleKey));
  const newCycles = scan.cycles.filter((cycle) => !allowedCycleKeys.has(cycle.key));
  const currentCycleKeys = new Set(scan.cycles.map((cycle) => cycle.key));
  let reducedEntries = 0;
  for (const cycle of baseline.allowedCycles ?? []) {
    if (!currentCycleKeys.has(cycleKey(cycle))) reducedEntries += 1;
  }
  for (const [rule, byFile] of Object.entries(baseline.allowedForbidden ?? {})) {
    for (const [file, byKey] of Object.entries(byFile)) {
      for (const [key, allowed] of Object.entries(byKey)) {
        if (allowed <= 0) continue;
        if ((counts.get(rule)?.get(file)?.get(key)?.count ?? 0) < allowed) reducedEntries += 1;
      }
    }
  }
  return { failures, newCycles, reducedEntries };
}

export async function discoverPackages(root: string): Promise<WorkspacePackage[]> {
  const packages: WorkspacePackage[] = [];
  for (const [top, kind] of [
    ['packages', 'package'],
    ['plugins', 'plugin'],
  ] as const) {
    const entries = await readDirectory(join(root, top));
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let manifest: { name?: unknown };
      try {
        manifest = JSON.parse(await readFile(join(root, top, entry.name, 'package.json'), 'utf8')) as {
          name?: unknown;
        };
      } catch {
        continue;
      }
      if (typeof manifest.name !== 'string') continue;
      const dir = `${top}/${entry.name}`;
      packages.push({
        name: manifest.name,
        dir,
        kind,
        isAdapter: top === 'packages' && entry.name.startsWith('adapter-'),
      });
    }
  }
  return packages;
}

export async function collectRepoFiles(root: string): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    const entries = await readDirectory(join(root, top));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      await walkSourceFiles(join(root, top, entry.name, 'src'), files);
      if (top === 'packages' && entry.name === 'web') {
        files.push(join(root, 'packages', 'web', 'server.ts'));
        files.push(join(root, 'packages', 'web', 'build.mjs'));
      }
      if (top === 'plugins') {
        const buildEntry = join(root, 'plugins', entry.name, 'build.mjs');
        try {
          await readFile(buildEntry, 'utf8');
          files.push(buildEntry);
        } catch {
          // Plugin without a build entry.
        }
      }
    }
  }
  const sources: Record<string, string> = {};
  for (const file of [...new Set(files)].sort()) {
    const rel = relative(root, file).replace(/\\/g, '/');
    try {
      sources[rel] = await readFile(file, 'utf8');
    } catch {
      // Generated or optional entry not present.
    }
  }
  return sources;
}
