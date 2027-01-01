/**
 * Plugin-surface coverage guard: new UI cannot ship without a way for plugins to
 * reach it. See `scripts/lib/surfaces.ts` for the rules.
 *
 * Usage:
 *   bun scripts/check-surfaces.ts
 *   bun scripts/check-surfaces.ts --self-test
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSurfaces } from '../packages/web-sdk/src/contracts/surfaces.ts';
import { loadSourceMap, walkSourceFiles } from './lib/repo-files.ts';
import { evaluateSurfaces } from './lib/surfaces.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_ROOT = join(ROOT, 'packages', 'web', 'src', 'client');
const EXEMPTIONS_PATH = join(ROOT, 'scripts', 'surface-exemptions.json');

function selfTest(): void {
  const sources = {
    'a.tsx':
      "export const Aa = defineSurface('x.a', AaView);\nfunction AaView() {}\nexport function Bee() {}\n",
    'b.tsx': [
      'export const Cee = defineSurface(',
      '  (p: { id: string }) => ["page", p.id].join("."),',
      '  Page,',
      ');',
      'export function Page() {}',
    ].join('\n'),
  };
  const clean = evaluateSurfaces({ sources, exemptions: { leaf: ['a.tsx#Bee'] }, catalog: ['x.a'] });
  const broken = evaluateSurfaces({ sources, exemptions: { leaf: ['a.tsx#Gone'] }, catalog: ['x.unused'] });
  const expected = ['a.tsx#Bee', 'a.tsx#Gone', 'x.a', 'x.unused'];
  if (clean.length !== 0) throw new Error(`surfaces self-test: expected no failure, got ${clean.join('; ')}`);
  if (broken.map((line) => line.split(':')[0]).join() !== expected.join()) {
    throw new Error(`surfaces self-test: unexpected failures ${broken.join('; ')}`);
  }
}

async function check(): Promise<void> {
  const files: string[] = [];
  await walkSourceFiles(CLIENT_ROOT, files, new Set(['gallery']));
  const loaded = await loadSourceMap(
    ROOT,
    files.filter((file) => file.endsWith('.tsx')),
  );
  const sources = Object.fromEntries(
    Object.entries(loaded).map(([path, source]) => [relative(CLIENT_ROOT, join(ROOT, path)), source]),
  );
  const exemptions = JSON.parse(await readFile(EXEMPTIONS_PATH, 'utf8')) as Record<string, string[]>;
  const failures = evaluateSurfaces({ sources, exemptions, catalog: listSurfaces().map(({ id }) => id) });
  if (failures.length > 0) {
    console.error(`Plugin surface guard failed:\n${failures.map((line) => `  ${line}`).join('\n')}`);
    process.exit(1);
  }
}

if (process.argv.includes('--self-test')) selfTest();
else await check();
