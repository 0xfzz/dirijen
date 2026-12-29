import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFileSync } from '@dirijen/platform';
import { existsSync, mkdtemp, readFile, rm, writeFile } from '@dirijen/platform/fs';
import { wrapPluginLayer } from '../shared/plugin-css-layer.ts';
import { isRecord } from '../shared/primitives.ts';
import { createNodeModuleLoader } from './node-module-loader.ts';
import {
  hasMaterialTailwindUtilities,
  splitTopLevelCssImports,
  stripTailwindCommentHeader,
} from './plugin-build-policy.ts';
import type { ModuleLoaderPort, StyleCompilerPort } from './ports.ts';
import { resolveStyleSourceDirs } from './style-sources.ts';

export interface TailwindCompileDeps {
  readonly bin: string;
  readonly themeCss: string;
  readonly utilitiesCss: string;
  readonly tokensCss: string;
}

export function resolveTailwindCompileDeps(
  root: string,
  bases: readonly string[] = [
    join(root, 'package.json'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'),
    import.meta.url,
  ],
  moduleLoader: ModuleLoaderPort = createNodeModuleLoader(),
): TailwindCompileDeps | null {
  const tokensCss = resolve(dirname(fileURLToPath(import.meta.url)), '../ui/styles/plugin-tokens.css');
  if (!existsSync(tokensCss)) return null;
  for (const base of bases) {
    try {
      const cliPkgPath = moduleLoader.resolve('@tailwindcss/cli/package.json', base);
      const cliPkg = readJsonFileSync(cliPkgPath);
      const binField = isRecord(cliPkg) ? cliPkg['bin'] : undefined;
      const relBin =
        typeof binField === 'string'
          ? binField
          : isRecord(binField) && typeof binField['tailwindcss'] === 'string'
            ? binField['tailwindcss']
            : undefined;
      if (!relBin) continue;
      const bin = resolve(dirname(cliPkgPath), relBin);
      const themeCss = moduleLoader.resolve('tailwindcss/theme.css', base);
      const utilitiesCss = moduleLoader.resolve('tailwindcss/utilities.css', base);
      if (existsSync(bin) && existsSync(themeCss) && existsSync(utilitiesCss)) {
        return { bin, themeCss, utilitiesCss, tokensCss };
      }
    } catch {
      // Try next resolution base.
    }
  }
  return null;
}

export interface StyleCompilerRuntime {
  readonly runTailwind?:
    | ((bin: string, args: readonly string[], cwd: string) => void | Promise<void>)
    | undefined;
}

/**
 * Default Tailwind/build-exec adapter for `StyleCompilerPort`. The spawn lives
 * here (a dev-tooling platform boundary), not in the bundler orchestration.
 */
export function createDefaultStyleCompiler(runtime: StyleCompilerRuntime = {}): StyleCompilerPort {
  const runTailwind =
    runtime.runTailwind ??
    ((bin: string, args: readonly string[], cwd: string) => {
      execFileSync(bin, [...args], { cwd, stdio: 'pipe' });
    });

  return {
    async compile(input) {
      const rawStyles = input.hasStylesFile ? input.rawStyles : '';
      const tailwindDeps = input.hasClient ? resolveTailwindCompileDeps(input.root) : null;

      if (tailwindDeps === null) {
        if (!input.hasStylesFile) return null;
        const wrapped = wrapPluginLayer(rawStyles);
        return wrapped === '' ? rawStyles : `${wrapped}\n`;
      }

      const scanRoot = dirname(input.clientEntry).replace(/\\/g, '/');
      const { imports, body } = splitTopLevelCssImports(rawStyles);
      const workDir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-css-'));
      try {
        const entryCssPath = join(workDir, 'entry.css');
        const outCssPath = join(workDir, 'out.css');
        const entryLines = [
          `@import "${tailwindDeps.themeCss.replace(/\\/g, '/')}" reference;`,
          `@import "${tailwindDeps.utilitiesCss.replace(/\\/g, '/')}" source(none);`,
          `@import "${tailwindDeps.tokensCss.replace(/\\/g, '/')}";`,
          `@source "${scanRoot}/**/*.{ts,tsx}";`,
          ...resolveStyleSourceDirs(input.root, createNodeModuleLoader()).map(
            (dir) => `@source "${dir.replace(/\\/g, '/')}/**/*.{ts,tsx}";`,
          ),
          ...(body !== '' ? [body] : []),
        ];
        await writeFile(entryCssPath, entryLines.join('\n'), 'utf8');
        await runTailwind(tailwindDeps.bin, ['-i', entryCssPath, '-o', outCssPath, '--minify'], input.root);
        const compiled = stripTailwindCommentHeader(await readFile(outCssPath, 'utf8'));
        if (!input.hasStylesFile && imports.length === 0 && !hasMaterialTailwindUtilities(compiled)) {
          return null;
        }
        const combinedRaw = [...imports, compiled].filter(Boolean).join('\n');
        const wrapped = wrapPluginLayer(combinedRaw);
        return wrapped === '' ? rawStyles : `${wrapped}\n`;
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    },
  };
}
