import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const CAP = 50;
// Ratchet: biome-ignore / biome-ignore-all suppressions may not grow above this baseline.
const BIOME_IGNORE_MAX = 59;
const DISABLED_FLAGS = [
  'exactOptionalPropertyTypes',
  'noPropertyAccessFromIndexSignature',
  'noUncheckedIndexedAccess',
  'noUncheckedSideEffectImports',
  'strict',
] as const;
const CATEGORIES = [
  'tsconfig-todo-strict',
  'tsconfig-strict-disabled',
  'ts-ignore',
  'ts-nocheck',
  'as-unknown-as',
  'explicit-any',
  'biome-ignore-no-reason',
] as const;

type Category = (typeof CATEGORIES)[number];

interface Finding {
  category: Category;
  file: string;
  line: number;
  text: string;
}

function snippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 160)}...` : trimmed;
}

async function readEntries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readEntries(dir);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const nested = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name === 'node_modules' || entry.name === 'dist') return [];
      const child = join(dir, entry.name);
      if (entry.isDirectory()) return collectFiles(child);
      return entry.isFile() ? [child] : [];
    }),
  );
  return nested.flat();
}

async function scanTsconfig(absPath: string): Promise<Finding[]> {
  let content: string;
  try {
    content = await readFile(absPath, 'utf8');
  } catch {
    return [];
  }
  const file = relative(ROOT, absPath);
  const findings: Finding[] = [];
  const disabledPatterns = DISABLED_FLAGS.map((flag) => new RegExp(`"${flag}"\\s*:\\s*false\\b`));
  content.split('\n').forEach((line, index) => {
    const lineNumber = index + 1;
    if (/TODO strict/.test(line)) {
      findings.push({
        category: 'tsconfig-todo-strict',
        file,
        line: lineNumber,
        text: snippet(line),
      });
    }
    if (disabledPatterns.some((pattern) => pattern.test(line))) {
      findings.push({
        category: 'tsconfig-strict-disabled',
        file,
        line: lineNumber,
        text: snippet(line),
      });
    }
  });
  return findings;
}

async function scanSource(absPath: string): Promise<Finding[]> {
  let content: string;
  try {
    content = await readFile(absPath, 'utf8');
  } catch {
    return [];
  }
  const file = relative(ROOT, absPath);
  const findings: Finding[] = [];
  let inBlockComment = false;
  content.split('\n').forEach((line, index) => {
    const lineNumber = index + 1;
    const startedInBlockComment = inBlockComment;
    // The ts-ignore and ts-nocheck directives are themselves comments, so
    // check the raw line (unless in a block comment) before stripping.
    if (!startedInBlockComment) {
      if (/@ts-ignore/.test(line)) {
        findings.push({
          category: 'ts-ignore',
          file,
          line: lineNumber,
          text: snippet(line),
        });
      }
      if (/@ts-nocheck/.test(line)) {
        findings.push({
          category: 'ts-nocheck',
          file,
          line: lineNumber,
          text: snippet(line),
        });
      }
    }
    // Strip block comments (tracking /* */ state across lines) and any
    // trailing // comment so prose in comments cannot trigger code patterns.
    let code = '';
    let i = 0;
    while (i < line.length) {
      if (inBlockComment) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          i = line.length;
          break;
        }
        inBlockComment = false;
        i = end + 2;
      } else if (line.startsWith('/*', i)) {
        inBlockComment = true;
        i += 2;
      } else if (line.startsWith('//', i)) {
        break;
      } else {
        code += line[i];
        i += 1;
      }
    }
    if (code.length === 0) return;
    if (/\bas unknown as\b/.test(code)) {
      findings.push({
        category: 'as-unknown-as',
        file,
        line: lineNumber,
        text: snippet(line),
      });
    }
    if (/:\s*any\b|as any\b|<any>/.test(code)) {
      findings.push({
        category: 'explicit-any',
        file,
        line: lineNumber,
        text: snippet(line),
      });
    }
  });
  return findings;
}

async function sourceFiles(): Promise<string[]> {
  const tops = ['packages', 'plugins'];
  const nested = await Promise.all(
    tops.map(async (top) => {
      const entries = await readEntries(join(ROOT, top));
      const dirs = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      const perPackage = await Promise.all(dirs.map((name) => collectFiles(join(ROOT, top, name, 'src'))));
      return perPackage.flat();
    }),
  );
  return nested
    .flat()
    .filter((file) => /\.(ts|tsx|mts|cts)$/.test(file))
    .sort();
}

async function tsconfigFiles(): Promise<string[]> {
  const nested = await Promise.all(['packages', 'plugins'].map((top) => collectFiles(join(ROOT, top))));
  const found = nested.flat().filter((file) => file.endsWith('tsconfig.json'));
  const rootEntries = await readEntries(ROOT);
  const rootConfigs = rootEntries
    .filter((entry) => entry.isFile() && /^tsconfig(\..+)?\.json$/.test(entry.name))
    .map((entry) => join(ROOT, entry.name));
  return [...rootConfigs, ...found].sort();
}

async function scanBiomeIgnores(): Promise<{ count: number; noReason: Finding[] }> {
  const tops = ['packages', 'plugins'];
  const nested = await Promise.all(
    tops.map(async (top) => {
      const entries = await readEntries(join(ROOT, top));
      const dirs = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      const perPackage = await Promise.all(
        dirs.map(async (name) => {
          const base = join(ROOT, top, name);
          return (
            await Promise.all([collectFiles(join(base, 'src')), collectFiles(join(base, 'test'))])
          ).flat();
        }),
      );
      return perPackage.flat();
    }),
  );
  const files = nested
    .flat()
    .filter((file) => /\.(ts|tsx|mts|cts)$/.test(file))
    .sort();
  let count = 0;
  const noReason: Finding[] = [];
  await Promise.all(
    files.map(async (absPath) => {
      let content: string;
      try {
        content = await readFile(absPath, 'utf8');
      } catch {
        return;
      }
      const file = relative(ROOT, absPath);
      content.split('\n').forEach((line, index) => {
        if (!/biome-ignore(?:-all)?\b/.test(line)) return;
        count += 1;
        if (!/biome-ignore(?:-all)?\s+[^:\s]+:\s*\S/.test(line)) {
          noReason.push({
            category: 'biome-ignore-no-reason',
            file,
            line: index + 1,
            text: snippet(line),
          });
        }
      });
    }),
  );
  return { count, noReason };
}

async function main(): Promise<void> {
  console.log('check-strict: strict TypeScript scan');
  console.log(
    'note: non-null assertions are not regex-scanned here (too noisy); rely on Biome (style/noNonNullAssertion is error).',
  );
  console.log(
    'note: line and block comments are stripped before code-pattern checks, except @ts-ignore/@ts-nocheck directives which are comments.',
  );

  const tsconfigs = await tsconfigFiles();
  const sources = await sourceFiles();
  const tsconfigFindings = (await Promise.all(tsconfigs.map(scanTsconfig))).flat();
  const sourceFindings = (await Promise.all(sources.map(scanSource))).flat();
  const biomeIgnores = await scanBiomeIgnores();
  const all = [...tsconfigFindings, ...sourceFindings, ...biomeIgnores.noReason];

  console.log(
    `scanned: ${tsconfigs.length} tsconfig*.json file(s), ${sources.length} source file(s) under packages/*/src and plugins/*/src`,
  );

  let total = 0;
  for (const category of CATEGORIES) {
    const list = all.filter((finding) => finding.category === category);
    total += list.length;
    console.log(`${category}: ${list.length}`);
    for (const finding of list.slice(0, CAP)) {
      console.log(`  ${finding.file}:${finding.line}: ${finding.text}`);
    }
    if (list.length > CAP) {
      console.log(`  ... and ${list.length - CAP} more`);
    }
  }

  const ratchetExceeded = biomeIgnores.count > BIOME_IGNORE_MAX;
  console.log(
    `biome-ignore: ${biomeIgnores.count}/${BIOME_IGNORE_MAX}${ratchetExceeded ? ' (EXCEEDED)' : ''}`,
  );
  if (ratchetExceeded) total += biomeIgnores.count - BIOME_IGNORE_MAX;

  console.log(total > 0 ? `check-strict: FAIL total=${total}` : 'check-strict: PASS total=0');
  process.exit(total > 0 ? 1 : 0);
}

await main();
