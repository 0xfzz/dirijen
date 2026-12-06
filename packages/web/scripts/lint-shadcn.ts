#!/usr/bin/env node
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
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = join(HERE, '..');

const BANNED_HTML_TAGS = new Set([
  'button',
  'input',
  'select',
  'option',
  'textarea',
  'label',
  'dialog',
  'details',
  'summary',
  'hr',
]);

const BANNED_ICON_PACKAGES = new Set([
  'lucide-react',
  '@heroicons/react',
  'react-icons',
  '@radix-ui/react-icons',
]);

const COLOR_LITERAL_RE = /(?:^|[\s:'"`])(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|rgba?\()/;

/** Providers mounted globally around the root app rather than instantiated inside gallery cards. */
const GALLERY_GLOBAL_PROVIDERS = new Set(['ToastProvider']);

/** Pure utility hooks or helper functions exported from component files (not JSX components). */
const NON_COMPONENT_EXPORTS = new Set(['sessionTone', 'useToast']);

export interface LintViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface LintSummary {
  primitiveFiles: number;
  reusableFiles: number;
  consumerFiles: number;
  exportedPrimitives: number;
  coveredPrimitives: number;
  primitiveCoverage: number;
  exportedReusable: number;
  coveredReusable: number;
  reusableCoverage: number;
}

export interface LintResult {
  violations: LintViolation[];
  summary: LintSummary;
}

function listTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsxFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.tsx')) out.push(full);
  }
  return out.sort();
}

function lineOf(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function isPascalCase(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

function addExportedSymbolsFromFile(sourceFile: ts.SourceFile, target: Set<string>): void {
  const visit = (node: ts.Node): void => {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      if (node.isTypeOnly) return;
      for (const spec of node.exportClause.elements) {
        if (spec.isTypeOnly) continue;
        const exported = spec.name.text;
        if (isPascalCase(exported) && !NON_COMPONENT_EXPORTS.has(exported)) target.add(exported);
      }
      return;
    }

    if (ts.canHaveModifiers(node)) {
      const modifiers = ts.getModifiers(node);
      const isExport = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
      if (isExport) {
        if (ts.isFunctionDeclaration(node) && node.name && isPascalCase(node.name.text)) {
          if (!NON_COMPONENT_EXPORTS.has(node.name.text)) target.add(node.name.text);
        } else if (ts.isVariableStatement(node)) {
          for (const decl of node.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && isPascalCase(decl.name.text)) {
              if (!NON_COMPONENT_EXPORTS.has(decl.name.text)) target.add(decl.name.text);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function tagNameOf(expr: ts.JsxTagNameExpression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return expr.getText();
}

function hasRoleAlert(attrs: ts.JsxAttributes): boolean {
  for (const prop of attrs.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    if (!ts.isIdentifier(prop.name) || prop.name.text !== 'role' || prop.initializer === undefined) continue;
    if (ts.isStringLiteral(prop.initializer) && prop.initializer.text === 'alert') return true;
  }
  return false;
}

export function lintFileSource(
  relPath: string,
  sourceText: string,
  options: { isPrimitive: boolean; allowAlertRole?: boolean },
): { violations: LintViolation[]; renderedTags: Set<string>; importsCn: boolean; hasDataSlot: boolean } {
  const sourceFile = ts.createSourceFile(
    relPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const violations: LintViolation[] = [];
  const renderedTags = new Set<string>();
  let importsCn = false;
  let hasDataSlot = false;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (
        BANNED_ICON_PACKAGES.has(spec) ||
        [...BANNED_ICON_PACKAGES].some((pkg) => spec.startsWith(`${pkg}/`))
      ) {
        violations.push({
          file: relPath,
          line: lineOf(sourceFile, node.getStart(sourceFile)),
          rule: 'shadcn/icon-library',
          message: `Forbidden icon import '${spec}' — use '@phosphor-icons/react' only.`,
        });
      }
      if (spec === '@dirijen/web-sdk/ui' || spec.endsWith('lib/utils.ts') || spec === '@/lib/utils') {
        importsCn = true;
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = tagNameOf(node.tagName);
      renderedTags.add(tag);

      if (!options.isPrimitive) {
        if (BANNED_HTML_TAGS.has(tag)) {
          violations.push({
            file: relPath,
            line: lineOf(sourceFile, node.getStart(sourceFile)),
            rule: 'shadcn/no-raw-primitive',
            message: `Raw <${tag}> is disallowed outside ui/ primitives; use the shared shadcn UI component instead.`,
          });
        }
        if (tag === 'div' && !options.allowAlertRole && hasRoleAlert(node.attributes)) {
          violations.push({
            file: relPath,
            line: lineOf(sourceFile, node.getStart(sourceFile)),
            rule: 'shadcn/use-alert-primitive',
            message: 'Use <Alert> or <RefusalNotice> instead of raw <div role="alert">.',
          });
        }
        if (tag === 'svg') {
          violations.push({
            file: relPath,
            line: lineOf(sourceFile, node.getStart(sourceFile)),
            rule: 'shadcn/no-raw-svg-icon',
            message: 'Raw <svg> is disallowed; use @phosphor-icons/react components.',
          });
        }
      }
    }

    if (ts.isJsxAttribute(node)) {
      const attrName = ts.isIdentifier(node.name) ? node.name.text : node.name.getText();
      if (attrName === 'data-slot') hasDataSlot = true;
      if (
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        COLOR_LITERAL_RE.test(node.initializer.text)
      ) {
        violations.push({
          file: relPath,
          line: lineOf(sourceFile, node.getStart(sourceFile)),
          rule: 'shadcn/no-hardcoded-color',
          message: `Avoid hardcoded color literal in attribute '${attrName}'; use semantic CSS tokens.`,
        });
      }
    }

    if (ts.isStringLiteral(node) && ts.isJsxExpression(node.parent) && COLOR_LITERAL_RE.test(node.text)) {
      violations.push({
        file: relPath,
        line: lineOf(sourceFile, node.getStart(sourceFile)),
        rule: 'shadcn/no-hardcoded-color',
        message: 'Avoid hardcoded color literal; use semantic CSS tokens.',
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (options.isPrimitive) {
    if (!importsCn) {
      violations.push({
        file: relPath,
        line: 1,
        rule: 'shadcn/primitive-cn',
        message: 'Every UI primitive must import `cn` from `@dirijen/web-sdk/ui`.',
      });
    }
    if (!hasDataSlot) {
      violations.push({
        file: relPath,
        line: 1,
        rule: 'shadcn/primitive-data-slot',
        message: 'Every UI primitive must expose `data-slot="..."`.',
      });
    }
  }

  return { violations, renderedTags, importsCn, hasDataSlot };
}

export function validateComponentsConfig(rootDir: string): LintViolation[] {
  const file = 'components.json';
  const fullPath = join(rootDir, file);
  const violations: LintViolation[] = [];

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    return [
      {
        file,
        line: 1,
        rule: 'shadcn/components-json',
        message: `Unable to read components.json: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }

  if (parsed.style !== 'new-york') {
    violations.push({ file, line: 1, rule: 'shadcn/components-json', message: 'style must be "new-york".' });
  }
  if (parsed.iconLibrary !== 'phosphor') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'iconLibrary must be "phosphor".',
    });
  }
  const tailwind = (parsed.tailwind ?? {}) as Record<string, unknown>;
  if (tailwind.cssVariables !== true || tailwind.baseColor !== 'neutral' || tailwind.prefix !== '') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'tailwind config must use neutral baseColor, cssVariables: true, and prefix: "".',
    });
  }
  const aliases = (parsed.aliases ?? {}) as Record<string, unknown>;
  if (
    aliases.components !== '@/components' ||
    aliases.ui !== '@/components/ui' ||
    aliases.utils !== '@/lib/utils'
  ) {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'aliases must map @/components, @/components/ui, and @/lib/utils.',
    });
  }

  return violations;
}

export interface LintShadcnOptions {
  /**
   * Root of `@dirijen/web-sdk`. When set (or auto-detected as the sibling
   * workspace), UI primitives and reusable composites are read from the SDK and
   * only the app (consumers + gallery) is read from `rootDir`.
   */
  readonly sdkRoot?: string;
}

function resolveSdkRoot(rootDir: string, explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  const sibling = join(rootDir, '..', 'web-sdk');
  return existsSync(join(sibling, 'src', 'ui', 'components', 'ui')) ? sibling : undefined;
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
  const reusableFiles = listTsx(reusableDir).filter((file) => dirname(file) === reusableDir);
  const consumerFiles = [...new Set([...allTsx, ...reusableFiles])].filter(
    (file) => !file.startsWith(`${uiDir}/`),
  );
  const galleryFiles = listTsx(galleryDir);

  const exportedPrimitives = new Set<string>();
  const exportedReusable = new Set<string>();
  const galleryRenderedTags = new Set<string>();

  for (const file of uiFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    addExportedSymbolsFromFile(sourceFile, exportedPrimitives);
    const res = lintFileSource(relPath, text, { isPrimitive: true });
    violations.push(...res.violations);
  }

  for (const file of reusableFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    addExportedSymbolsFromFile(sourceFile, exportedReusable);
  }

  for (const file of consumerFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    const res = lintFileSource(relPath, text, {
      isPrimitive: false,
      allowAlertRole: basename(file) === 'field.tsx',
    });
    violations.push(...res.violations);
    if (galleryFiles.includes(file)) {
      for (const tag of res.renderedTags) galleryRenderedTags.add(tag);
    }
  }

  // Verify 100% of exported UI primitives & reusable components are rendered in the Gallery.
  let coveredPrimitives = 0;
  for (const sym of exportedPrimitives) {
    if (galleryRenderedTags.has(sym) || GALLERY_GLOBAL_PROVIDERS.has(sym)) {
      coveredPrimitives++;
    } else {
      violations.push({
        file: 'src/client/gallery/',
        line: 1,
        rule: 'shadcn/gallery-coverage',
        message: `UI primitive <${sym}> is missing from the UI Components Gallery.`,
      });
    }
  }

  let coveredReusable = 0;
  for (const sym of exportedReusable) {
    if (galleryRenderedTags.has(sym) || GALLERY_GLOBAL_PROVIDERS.has(sym)) {
      coveredReusable++;
    } else {
      violations.push({
        file: 'src/client/gallery/',
        line: 1,
        rule: 'shadcn/gallery-coverage',
        message: `Shared component <${sym}> is missing from the UI Components Gallery.`,
      });
    }
  }

  const primitiveCoverage =
    exportedPrimitives.size === 0 ? 100 : Math.round((coveredPrimitives / exportedPrimitives.size) * 100);
  const reusableCoverage =
    exportedReusable.size === 0 ? 100 : Math.round((coveredReusable / exportedReusable.size) * 100);

  return {
    violations,
    summary: {
      primitiveFiles: uiFiles.length,
      reusableFiles: reusableFiles.length,
      consumerFiles: consumerFiles.length,
      exportedPrimitives: exportedPrimitives.size,
      coveredPrimitives,
      primitiveCoverage,
      exportedReusable: exportedReusable.size,
      coveredReusable,
      reusableCoverage,
    },
  };
}

function runCli(): void {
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
    `shadcn lint passed (${summary.primitiveFiles} primitives · ${summary.reusableFiles} shared components · ${summary.consumerFiles} files · ${summary.primitiveCoverage}% primitive gallery coverage · ${summary.reusableCoverage}% shared component gallery coverage)\n`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
