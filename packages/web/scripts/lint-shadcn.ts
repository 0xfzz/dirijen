#!/usr/bin/env bun
/**
 * AST-backed shadcn/ui consistency linter & 100% gallery coverage check.
 *
 * Enforces:
 *   1. Valid `components.json` matching `@dirijen/web`'s Tailwind v4 + Phosphor setup.
 *   2. Every primitive in `src/client/components/ui/*.tsx` uses `cn()`, emits
 *      `data-slot="..."`, avoids forbidden icon libs, and avoids raw hex/rgb colors.
 *   3. Consumer components outside `src/client/components/ui/` never bypass the
 *      primitive layer with raw `<button>`, `<input>`, `<select>`, `<textarea>`,
 *      `<label>`, `<dialog>`, `<details>`, `<summary>`, `<hr>`, `<div role="alert">`,
 *      raw UI `<svg>` icons, or hardcoded color literals.
 *   4. 100% of exported UI primitives and shared reusable components are
 *      imported and rendered in the `/__ui-gallery` Components Gallery.
 *
 * Rule walkers live in `shadcn-ast.ts`, config checks in `shadcn-config.ts`,
 * design-contract checks in `shadcn-design-contract.ts`, and gallery coverage
 * in `shadcn-gallery.ts`, and the raw text-size ratchet in
 * `shadcn-text-ratchet.ts`. Policy predicates stay in `@dirijen/web-sdk`'s
 * `ui-lint-policy.ts`.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ScriptKind } from 'typescript/ast';
import { API } from 'typescript/sync';
import { withTypeScriptSpawnShim } from '../../web-sdk/src/dev/typescript-sync-spawn.ts';
import { addExportedSymbolsFromFile, isReExportOnly, lintSourceFile, listTsxFiles } from './shadcn-ast.ts';
import { resolveSdkRoot, validateComponentsConfig } from './shadcn-config.ts';
import { validateDesignContract } from './shadcn-design-contract.ts';
import { evaluateGalleryCoverage, REQUIRED_WORKSPACE_GALLERY_COMPONENTS } from './shadcn-gallery.ts';
import { checkTextSizeRatchet, countRawTextSizes, type TextSizeCounts } from './shadcn-text-ratchet.ts';
import type { LintResult, LintShadcnOptions, LintViolation } from './shadcn-types.ts';

export { lintFileSource } from './shadcn-ast.ts';
export type {
  LintResult,
  LintShadcnOptions,
  LintSummary,
  LintViolation,
} from './shadcn-types.ts';
export { REQUIRED_WORKSPACE_GALLERY_COMPONENTS, validateComponentsConfig, validateDesignContract };

const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = join(HERE, '..');
const REPO_ROOT = join(WEB_ROOT, '..', '..');
const TEXT_BASELINE_PATH = join(HERE, 'shadcn-text-baseline.json');

/** The ratchet applies to this repository only; fixture roots have no baseline. */
function textRatchetViolations(rootDir: string): LintViolation[] {
  if (rootDir !== WEB_ROOT) return [];
  const baseline = JSON.parse(readFileSync(TEXT_BASELINE_PATH, 'utf8')) as TextSizeCounts;
  return checkTextSizeRatchet(countRawTextSizes(REPO_ROOT), baseline);
}

export function lintShadcn(rootDir: string = WEB_ROOT, options: LintShadcnOptions = {}): LintResult {
  const clientDir = join(rootDir, 'src', 'client');
  const galleryDir = join(clientDir, 'gallery');
  const sdkRoot = resolveSdkRoot(rootDir, options.sdkRoot);
  const uiDir = sdkRoot
    ? join(sdkRoot, 'src', 'ui', 'components', 'ui')
    : join(clientDir, 'components', 'ui');
  const reusableDir = sdkRoot ? join(sdkRoot, 'src', 'ui', 'components') : join(clientDir, 'components');

  const violations: LintViolation[] = [...validateComponentsConfig(rootDir)];

  const listTsx = (dir: string): string[] => (existsSync(dir) ? listTsxFiles(dir) : []);
  const allTsx = listTsx(clientDir);
  const uiFiles = listTsx(uiDir);
  const composedDir = join(reusableDir, 'composed');
  const reusableFiles = listTsx(reusableDir).filter(
    (file) => dirname(file) === reusableDir || dirname(file) === composedDir,
  );
  const consumerFiles = [...new Set([...allTsx, ...reusableFiles])].filter(
    (file) => !file.startsWith(`${uiDir}/`),
  );
  const galleryFiles = listTsx(galleryDir);

  violations.push(...validateDesignContract(rootDir, sdkRoot, uiDir));
  violations.push(...textRatchetViolations(rootDir));

  const exportedPrimitives = new Set<string>();
  const exportedReusable = new Set<string>();
  const galleryRenderedTags = new Set<string>();
  using api = withTypeScriptSpawnShim(() => new API());

  for (const file of uiFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    using retained = api.createSourceFile(relPath, text, { scriptKind: ScriptKind.TSX });
    addExportedSymbolsFromFile(retained.sourceFile, exportedPrimitives);
    if (!isReExportOnly(retained.sourceFile)) {
      const res = lintSourceFile(relPath, retained.sourceFile, { isPrimitive: true });
      violations.push(...res.violations);
    }
  }

  for (const file of reusableFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    using retained = api.createSourceFile(relPath, text, { scriptKind: ScriptKind.TSX });
    addExportedSymbolsFromFile(retained.sourceFile, exportedReusable);
  }

  for (const file of consumerFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    using retained = api.createSourceFile(relPath, text, { scriptKind: ScriptKind.TSX });
    const res = lintSourceFile(relPath, retained.sourceFile, {
      isPrimitive: false,
      allowAlertRole: basename(file) === 'field.tsx',
    });
    violations.push(...res.violations);
    if (galleryFiles.includes(file)) {
      for (const tag of res.renderedTags) galleryRenderedTags.add(tag);
    }
  }

  // Verify 100% of exported UI primitives & reusable components are rendered in the Gallery.
  const templatesDir = join(clientDir, 'templates');
  const templateFiles = listTsx(templatesDir);
  const exportedTemplates = new Set<string>();
  for (const file of templateFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    using retained = api.createSourceFile(relPath, text, { scriptKind: ScriptKind.TSX });
    addExportedSymbolsFromFile(retained.sourceFile, exportedTemplates);
  }

  const coverage = evaluateGalleryCoverage({
    exportedPrimitives,
    exportedReusable,
    exportedTemplates,
    galleryRenderedTags,
    galleryFiles,
    sdkRoot,
  });
  violations.push(...coverage.violations);

  const primitiveCoverage =
    exportedPrimitives.size === 0
      ? 100
      : Math.round((coverage.coveredPrimitives / exportedPrimitives.size) * 100);
  const reusableCoverage =
    exportedReusable.size === 0 ? 100 : Math.round((coverage.coveredReusable / exportedReusable.size) * 100);
  const templateCoverage =
    exportedTemplates.size === 0
      ? 100
      : Math.round((coverage.coveredTemplates / exportedTemplates.size) * 100);
  const workspaceCoverage =
    REQUIRED_WORKSPACE_GALLERY_COMPONENTS.size === 0
      ? 100
      : Math.round((coverage.coveredWorkspace / REQUIRED_WORKSPACE_GALLERY_COMPONENTS.size) * 100);

  return {
    violations,
    summary: {
      primitiveFiles: uiFiles.length,
      reusableFiles: reusableFiles.length,
      consumerFiles: consumerFiles.length,
      exportedPrimitives: exportedPrimitives.size,
      coveredPrimitives: coverage.coveredPrimitives,
      primitiveCoverage,
      exportedReusable: exportedReusable.size,
      coveredReusable: coverage.coveredReusable,
      reusableCoverage,
      coveredWorkspace: coverage.coveredWorkspace,
      workspaceCoverage,
      exportedTemplates: exportedTemplates.size,
      coveredTemplates: coverage.coveredTemplates,
      templateCoverage,
    },
  };
}

function runCli(): void {
  if (process.argv.includes('--write-baseline')) {
    writeFileSync(TEXT_BASELINE_PATH, `${JSON.stringify(countRawTextSizes(REPO_ROOT), null, 2)}\n`);
    process.stdout.write('shadcn lint: raw text-size baseline rewritten\n');
  }
  const result = lintShadcn(WEB_ROOT);
  const { summary, violations } = result;
  if (violations.length > 0) {
    for (const v of violations) {
      process.stderr.write(`${v.file}:${v.line} [${v.rule}] ${v.message}\n`);
    }
    process.stderr.write(`\n  shadcn lint failed: ${violations.length} violation(s)\n\n`);
    process.exit(1);
  }
  process.stdout.write(
    `shadcn lint passed (${summary.primitiveFiles} primitives · ${summary.reusableFiles} shared components · ${summary.consumerFiles} files · ${summary.primitiveCoverage}% primitive gallery coverage · ${summary.reusableCoverage}% shared component gallery coverage · ${summary.templateCoverage}% template gallery coverage · ${summary.workspaceCoverage}% workspace gallery coverage)\n`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
