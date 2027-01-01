/**
 * Ratchet for raw `text-ui-*` utilities. Semantic `type-*` roles carry size,
 * weight and line height together, so new code uses a role; existing sites are
 * frozen per file in `shadcn-text-baseline.json` and may only go down.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { LintViolation } from './shadcn-types.ts';

const RAW_TEXT_SIZE_RE = /(?<![\w-])text-ui-[a-z0-9]+/g;

/** Repository-relative roots whose UI the ratchet covers. Each plugin contributes its `src`. */
const RATCHET_ROOTS = ['packages/web/src/client', 'packages/web-sdk/src/ui'] as const;

export type TextSizeCounts = Readonly<Record<string, number>>;

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** `<plugin>/src` for every workspace plugin, or nothing outside the repository. */
export function pluginSourceDirs(repoRoot: string): string[] {
  const pluginsDir = join(repoRoot, 'plugins');
  if (!existsSync(pluginsDir)) return [];
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(pluginsDir, entry.name, 'src'));
}

export function countRawTextSizes(repoRoot: string): TextSizeCounts {
  const counts: Record<string, number> = {};
  const roots = [...RATCHET_ROOTS.map((root) => join(repoRoot, root)), ...pluginSourceDirs(repoRoot)];
  for (const file of roots.flatMap(sourceFiles).sort()) {
    const found = readFileSync(file, 'utf8').match(RAW_TEXT_SIZE_RE)?.length ?? 0;
    if (found > 0) counts[relative(repoRoot, file).replace(/\\/g, '/')] = found;
  }
  return counts;
}

export function checkTextSizeRatchet(counts: TextSizeCounts, baseline: TextSizeCounts): LintViolation[] {
  return Object.entries(counts).flatMap(([file, found]) => {
    const allowed = baseline[file] ?? 0;
    if (found <= allowed) return [];
    return [
      {
        file,
        line: 1,
        rule: 'design/raw-text-size',
        message: `${found} raw text-ui-* utilities, baseline allows ${allowed}. Use a semantic type-* role.`,
      },
    ];
  });
}
