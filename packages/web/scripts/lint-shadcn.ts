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
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  type JsxAttributes,
  type JsxTagNameExpression,
  type Node,
  ScriptKind,
  type SourceFile,
  SyntaxKind,
} from 'typescript/ast';
import {
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isNamedExports,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableStatement,
} from 'typescript/ast/is';
import { API } from 'typescript/sync';
import { withTypeScriptSpawnShim } from '../../web-sdk/src/dev/typescript-sync-spawn.ts';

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

/** Design-contract limits (audit F1/F5/F6/F7) that the component rules cannot see. */
const TYPE_FLOOR_PX = 11;
const MAX_SHADOW_TOKENS = 5;
const INSET_HIGHLIGHT_RE = /inset[^;{}]*rgba\(\s*255\s*,\s*255\s*,\s*255/;
/** `animate-pulse` is reserved for Skeleton; status liveness uses the halo ring. */
const PULSE_ALLOWED_FILES = new Set(['skeleton.tsx']);
/** Explicit mono variants are the only places raw font-family utilities remain. */
const RAW_FONT_FAMILY_ALLOWED_FILES = new Set([
  'packages/web-sdk/src/ui/components/ui/badge.tsx',
  'packages/web-sdk/src/ui/components/ui/textarea.tsx',
]);
/** 11px is reserved for keyboard keycaps and dense diff tables. */
const RAW_2XS_ALLOWED_FILES = new Set([
  'packages/web-sdk/src/ui/components/ui/kbd.tsx',
  'packages/web/src/client/git/diff-tables.tsx',
]);
/** Shadow utilities retired in favour of the single `--elev-*` ladder. */
const LEGACY_SHADOW_UTILITIES = [
  'shadow-card',
  'shadow-control',
  'shadow-raised',
  'shadow-button',
  'shadow-button-primary',
  'shadow-button-pressed',
  'shadow-composer',
  'shadow-menu',
  'shadow-toast',
  'shadow-dialog',
  'shadow-sheet',
  'shadow-grant',
  'shadow-pulse',
  'shadow-panel',
] as const;

const COLOR_LITERAL_RE = /(?:^|[\s:'"`])(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|rgba?\()/;

/** Providers mounted globally around the root app rather than instantiated inside gallery cards. */
const GALLERY_GLOBAL_PROVIDERS = new Set(['ToastProvider']);

/** Pure utility hooks or helper functions exported from component files (not JSX components). */
const NON_COMPONENT_EXPORTS = new Set(['sessionTone', 'useToast']);

/**
 * Production workspace surfaces that must be rendered by the live gallery.
 * SDK coverage above only sees `@dirijen/web-sdk/ui`; this set closes the
 * drift gap for `@dirijen/web`'s reusable host components.
 */
export const REQUIRED_WORKSPACE_GALLERY_COMPONENTS = new Set([
  'HarnessGlyph',
  'Composer',
  'ComposerReferencesBar',
  'ContextMeter',
  'OnboardingState',
  'WorkspaceGroupSection',
  'SessionRowItem',
  'PaneSection',
  'PaneTemplatePreview',
  'ThreadHeaderView',
  'SessionCwdContextBarView',
  'WorkspacePaneBar',
  'DetailPanel',
  'OverviewPanel',
  'FileBrowser',
  'GitDiffView',
  'PluginCard',
  'HarnessCard',
  'PermissionCard',
  'QuestionCard',
  'PlanCard',
  'FormCard',
  'AuthCard',
  'TrustCard',
  'LimitCard',
  'GenericCard',
  'BlockView',
  'DisplayRenderer',
] as const);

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
  coveredWorkspace: number;
  workspaceCoverage: number;
  exportedTemplates: number;
  coveredTemplates: number;
  templateCoverage: number;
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

function lineOf(sourceFile: SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function isPascalCase(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

function addExportedSymbolsFromFile(sourceFile: SourceFile, target: Set<string>): void {
  const visit = (node: Node): void => {
    if (isExportDeclaration(node) && node.exportClause && isNamedExports(node.exportClause)) {
      if (node.isTypeOnly) return;
      for (const spec of node.exportClause.elements) {
        if (spec.isTypeOnly) continue;
        const exported = spec.name.text;
        if (isPascalCase(exported) && !NON_COMPONENT_EXPORTS.has(exported)) target.add(exported);
      }
      return;
    }

    const modifiers = node.getModifiers();
    const isExport = modifiers?.some((m) => m.kind === SyntaxKind.ExportKeyword) ?? false;
    if (isExport) {
      if (isFunctionDeclaration(node) && node.name && isPascalCase(node.name.text)) {
        if (!NON_COMPONENT_EXPORTS.has(node.name.text)) target.add(node.name.text);
      } else if (isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (isIdentifier(decl.name) && isPascalCase(decl.name.text)) {
            if (!NON_COMPONENT_EXPORTS.has(decl.name.text)) target.add(decl.name.text);
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
}

function isReExportOnly(sourceFile: SourceFile): boolean {
  let hasExport = false;
  for (const statement of sourceFile.statements) {
    if (isImportDeclaration(statement)) continue;
    if (isExportDeclaration(statement)) {
      hasExport = true;
      continue;
    }
    return false;
  }
  return hasExport;
}

function tagNameOf(expr: JsxTagNameExpression, sourceFile: SourceFile): string {
  if (isIdentifier(expr)) return expr.text;
  if (isPropertyAccessExpression(expr)) return expr.name.text;
  return expr.getText(sourceFile);
}

function hasRoleAlert(attrs: JsxAttributes): boolean {
  for (const prop of attrs.properties) {
    if (!isJsxAttribute(prop)) continue;
    if (!isIdentifier(prop.name) || prop.name.text !== 'role' || prop.initializer === undefined) continue;
    if (isStringLiteral(prop.initializer) && prop.initializer.text === 'alert') return true;
  }
  return false;
}
function staticStringAttribute(attrs: JsxAttributes, name: string): string | undefined {
  for (const prop of attrs.properties) {
    if (!isJsxAttribute(prop)) continue;
    if (!isIdentifier(prop.name) || prop.name.text !== name || prop.initializer === undefined) continue;
    if (isStringLiteral(prop.initializer)) return prop.initializer.text;
  }
  return undefined;
}

const CARD_SLOT_TAGS = new Set(['CardHeader', 'CardContent', 'CardFooter']);

function lintSourceFile(
  relPath: string,
  sourceFile: SourceFile,
  options: { isPrimitive: boolean; allowAlertRole?: boolean },
): { violations: LintViolation[]; renderedTags: Set<string>; importsCn: boolean; hasDataSlot: boolean } {
  const violations: LintViolation[] = [];
  const renderedTags = new Set<string>();
  let importsCn = false;
  let hasDataSlot = false;

  const visit = (node: Node): void => {
    if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier)) {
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

    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      const tag = tagNameOf(node.tagName, sourceFile);
      renderedTags.add(tag);

      if (isJsxOpeningElement(node) && tag === 'Card' && !options.isPrimitive && isJsxElement(node.parent)) {
        const padding = staticStringAttribute(node.attributes, 'padding');
        if (padding !== 'none') {
          for (const child of node.parent.children) {
            if (!isJsxElement(child)) continue;
            const childTag = tagNameOf(child.openingElement.tagName, sourceFile);
            if (!CARD_SLOT_TAGS.has(childTag)) {
              violations.push({
                file: relPath,
                line: lineOf(sourceFile, child.getStart(sourceFile)),
                rule: 'design/card-slot-children',
                message: `Direct <${childTag}> inside <Card> gets zero padding; wrap it in CardHeader, CardContent, or CardFooter (or set padding="none").`,
              });
            }
          }
        }
      }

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
        if (tag === 'svg' && !relPath.endsWith(join('components', 'composed', 'agent-avatar.tsx'))) {
          violations.push({
            file: relPath,
            line: lineOf(sourceFile, node.getStart(sourceFile)),
            rule: 'shadcn/no-raw-svg-icon',
            message: 'Raw <svg> is disallowed; use @phosphor-icons/react components.',
          });
        }
      }
    }

    if (isJsxAttribute(node)) {
      const attrName = isIdentifier(node.name) ? node.name.text : node.name.getText(sourceFile);
      if (attrName === 'data-slot') hasDataSlot = true;
      if (
        node.initializer &&
        isStringLiteral(node.initializer) &&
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

    if (isStringLiteral(node) && isJsxExpression(node.parent) && COLOR_LITERAL_RE.test(node.text)) {
      violations.push({
        file: relPath,
        line: lineOf(sourceFile, node.getStart(sourceFile)),
        rule: 'shadcn/no-hardcoded-color',
        message: 'Avoid hardcoded color literal; use semantic CSS tokens.',
      });
    }

    node.forEachChild(visit);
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

export function lintFileSource(
  relPath: string,
  sourceText: string,
  options: { isPrimitive: boolean; allowAlertRole?: boolean },
): { violations: LintViolation[]; renderedTags: Set<string>; importsCn: boolean; hasDataSlot: boolean } {
  using api = withTypeScriptSpawnShim(() => new API());
  using retained = api.createSourceFile(relPath, sourceText, { scriptKind: ScriptKind.TSX });
  return lintSourceFile(relPath, retained.sourceFile, options);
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

  if (parsed['style'] !== 'new-york') {
    violations.push({ file, line: 1, rule: 'shadcn/components-json', message: 'style must be "new-york".' });
  }
  if (parsed['iconLibrary'] !== 'phosphor') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'iconLibrary must be "phosphor".',
    });
  }
  const tailwind = (parsed['tailwind'] ?? {}) as Record<string, unknown>;
  if (tailwind['cssVariables'] !== true || tailwind['baseColor'] !== 'neutral' || tailwind['prefix'] !== '') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'tailwind config must use neutral baseColor, cssVariables: true, and prefix: "".',
    });
  }
  const aliases = (parsed['aliases'] ?? {}) as Record<string, unknown>;
  const componentsAlias = typeof aliases['components'] === 'string' ? aliases['components'] : '';
  const uiAlias = typeof aliases['ui'] === 'string' ? aliases['ui'] : '';
  const utilsAlias = typeof aliases['utils'] === 'string' ? aliases['utils'] : '';
  const standardAliases =
    componentsAlias === '@/components' && uiAlias === '@/components/ui' && utilsAlias === '@/lib/utils';
  const resolvedWorkspaceAliases =
    componentsAlias !== '' &&
    uiAlias !== '' &&
    utilsAlias !== '' &&
    existsSync(join(rootDir, componentsAlias)) &&
    existsSync(join(rootDir, uiAlias));
  if (!standardAliases && !resolvedWorkspaceAliases) {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message:
        'aliases must map @/components, @/components/ui, and @/lib/utils (or existing workspace directories).',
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
  const composedDir = join(reusableDir, 'composed');
  const reusableFiles = listTsx(reusableDir).filter(
    (file) => dirname(file) === reusableDir || dirname(file) === composedDir,
  );
  const consumerFiles = [...new Set([...allTsx, ...reusableFiles])].filter(
    (file) => !file.startsWith(`${uiDir}/`),
  );
  const galleryFiles = listTsx(galleryDir);

  violations.push(...validateDesignContract(rootDir, sdkRoot, uiDir));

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

  const templatesDir = join(clientDir, 'templates');
  const templateFiles = listTsx(templatesDir);
  const exportedTemplates = new Set<string>();
  for (const file of templateFiles) {
    const relPath = relative(rootDir, file);
    const text = readFileSync(file, 'utf8');
    using retained = api.createSourceFile(relPath, text, { scriptKind: ScriptKind.TSX });
    addExportedSymbolsFromFile(retained.sourceFile, exportedTemplates);
  }
  let coveredTemplates = 0;
  for (const sym of exportedTemplates) {
    if (galleryRenderedTags.has(sym)) coveredTemplates++;
    else {
      violations.push({
        file: 'src/client/gallery/',
        line: 1,
        rule: 'shadcn/gallery-coverage',
        message: `Template <${sym}> is missing from the UI Components Gallery.`,
      });
    }
  }

  let coveredWorkspace = 0;
  if (sdkRoot !== undefined && galleryFiles.length > 0) {
    for (const sym of REQUIRED_WORKSPACE_GALLERY_COMPONENTS) {
      if (galleryRenderedTags.has(sym)) coveredWorkspace++;
      else {
        violations.push({
          file: 'src/client/gallery/',
          line: 1,
          rule: 'shadcn/gallery-coverage',
          message: `Workspace component <${sym}> is missing from the UI Components Gallery.`,
        });
      }
    }
  }

  const primitiveCoverage =
    exportedPrimitives.size === 0 ? 100 : Math.round((coveredPrimitives / exportedPrimitives.size) * 100);
  const reusableCoverage =
    exportedReusable.size === 0 ? 100 : Math.round((coveredReusable / exportedReusable.size) * 100);
  const templateCoverage =
    exportedTemplates.size === 0 ? 100 : Math.round((coveredTemplates / exportedTemplates.size) * 100);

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
      coveredWorkspace,
      workspaceCoverage:
        REQUIRED_WORKSPACE_GALLERY_COMPONENTS.size === 0
          ? 100
          : Math.round((coveredWorkspace / REQUIRED_WORKSPACE_GALLERY_COMPONENTS.size) * 100),
      exportedTemplates: exportedTemplates.size,
      coveredTemplates,
      templateCoverage,
    },
  };
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts'))) out.push(full);
  }
  return out.sort();
}

/**
 * The token-level design contract: type floor, one shadow vocabulary, and the
 * two idioms the audit retired (inset white highlights, translate-on-press).
 * Component rules cannot see any of these, so they get their own pass.
 */
export function validateDesignContract(
  rootDir: string,
  sdkRoot: string | undefined,
  uiDir: string,
): LintViolation[] {
  const violations: LintViolation[] = [];
  const globalsRel = join('src', 'client', 'styles', 'globals.css');
  const globalsPath = join(rootDir, globalsRel);

  if (existsSync(globalsPath)) {
    const css = readFileSync(globalsPath, 'utf8');
    const shadowTokens = new Set<string>();
    for (const match of css.matchAll(/--(shadow-[a-z0-9-]+)\s*:/g)) shadowTokens.add(match[1] as string);
    if (shadowTokens.size > MAX_SHADOW_TOKENS) {
      violations.push({
        file: globalsRel,
        line: 1,
        rule: 'design/shadow-vocabulary',
        message: `Found ${shadowTokens.size} --shadow-* tokens; the elevation ladder caps at ${MAX_SHADOW_TOKENS}.`,
      });
    }
    if (css.includes('@layer base') && !css.includes('-webkit-tap-highlight-color: transparent')) {
      violations.push({
        file: globalsRel,
        line: 1,
        rule: 'design/pwa-tap-highlight',
        message:
          'Base styles must suppress browser tap flash via `-webkit-tap-highlight-color: transparent`.',
      });
    }
    if (css.includes('window-controls-overlay') && !css.includes('no-drag')) {
      violations.push({
        file: globalsRel,
        line: 1,
        rule: 'design/pwa-titlebar-no-drag',
        message: 'window-controls-overlay drag strips must exempt interactive controls with `no-drag`.',
      });
    }
    css.split('\n').forEach((line, index) => {
      const typeMatch = /--ui-text-[a-z0-9-]+\s*:\s*(\d+(?:\.\d+)?)px/.exec(line);
      if (typeMatch !== null && Number(typeMatch[1]) < TYPE_FLOOR_PX) {
        violations.push({
          file: globalsRel,
          line: index + 1,
          rule: 'design/type-floor',
          message: `Type token is ${typeMatch[1]}px; the floor is ${TYPE_FLOOR_PX}px.`,
        });
      }
      if (INSET_HIGHLIGHT_RE.test(line)) {
        violations.push({
          file: globalsRel,
          line: index + 1,
          rule: 'design/no-inset-highlight',
          message: 'Inset white highlights were retired; use a solid-offset --elev-* shadow.',
        });
      }
    });
  }

  const roots = [join(rootDir, 'src')];
  if (sdkRoot !== undefined) roots.push(join(sdkRoot, 'src'));
  const sourceFiles: string[] = [];
  for (const root of roots) {
    if (existsSync(root)) sourceFiles.push(...listSourceFiles(root));
  }

  const reusableDir = dirname(uiDir);
  for (const file of sourceFiles) {
    const relPath = relative(rootDir, file);
    const normalizedFile = file.replace(/\\/g, '/');
    const inUiPrimitive = file.startsWith(`${uiDir}/`);
    const inSharedComponent = file.startsWith(`${reusableDir}/`);
    const inSdkUiSource = sdkRoot !== undefined && file.startsWith(join(sdkRoot, 'src', 'ui'));
    const inFormalClientUi = file.startsWith(join(rootDir, 'src', 'client'));
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const match of line.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
        if (Number(match[1]) < TYPE_FLOOR_PX) {
          violations.push({
            file: relPath,
            line: index + 1,
            rule: 'design/type-floor',
            message: `text-[${match[1]}px] is below the ${TYPE_FLOOR_PX}px floor; use a text-ui-* token.`,
          });
        }
      }
      if (INSET_HIGHLIGHT_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-inset-highlight',
          message: 'Inset white highlights were retired; use a solid-offset --elev-* shadow.',
        });
      }
      if (/\bactive:translate-y\b/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-press-translate',
          message: 'Press feedback is fill/opacity, not a position shift; drop active:translate-y.',
        });
      }
      if (/(?:^|[\s"'`])active:scale-/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/coarse-only-scale',
          message:
            'Scale press feedback must be gated behind `coarse:active:scale-*` so desktop pointers stay steady.',
        });
      }
      for (const legacy of LEGACY_SHADOW_UTILITIES) {
        if (new RegExp(`\\b${legacy}\\b`).test(line)) {
          violations.push({
            file: relPath,
            line: index + 1,
            rule: 'design/shadow-vocabulary',
            message: `'${legacy}' was retired; use the --elev-* ladder (shadow-elev-1/2/3).`,
          });
          break;
        }
      }
      if (/\banimate-pulse\b/.test(line) && !PULSE_ALLOWED_FILES.has(basename(file))) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/pulse-owner',
          message: 'animate-pulse is reserved for <Skeleton>; status liveness uses the pi-halo ring.',
        });
      }
      if (inSharedComponent && /\bbackdrop-blur\b/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-blur-surface',
          message: 'Frosted blur on menus/dialogs/toasts was retired; use an opaque surface.',
        });
      }
      if (/(?:^|[\s"'`:])text-(?:xs|sm|base|lg|xl|2xl|3xl|4xl)(?=$|[\s"'`:/])/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/ui-type-tokens',
          message:
            'UI files must use text-ui-* tokens instead of raw text-xs/sm/base/lg/xl/2xl/3xl/4xl classes.',
        });
      }
      const familyMatch = /(?:^|[\s"'`:])font-(sans|mono)(?=$|[\s"'`:])/.exec(line);
      if (
        familyMatch !== null &&
        ![...RAW_FONT_FAMILY_ALLOWED_FILES].some((allowed) => normalizedFile.endsWith(allowed))
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-family',
          message:
            'Raw font-sans/font-mono is disallowed; use a semantic type-* role or an explicit primitive mono variant.',
        });
      }
      if (/(?:^|[\s"'`:])leading-[^\s"'`:]+/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-leading',
          message: 'Raw leading-* utilities are disallowed; use a semantic type-* role.',
        });
      }
      if (/(?:^|[\s"'`:])tracking-(?:tight|wide|wider|normal)(?=$|[\s"'`:])/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-tracking',
          message: 'Raw tracking-* utilities are disallowed; use a semantic type-* role.',
        });
      }
      if (/(?:^|[\s"'`:])uppercase(?=$|[\s"'`:])/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-case',
          message: 'Raw uppercase is disallowed; use type-overline or another semantic type-* role.',
        });
      }
      if (/(?:^|[\s"'`:])font-bold(?=$|[\s"'`:])/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-weight',
          message: 'font-bold is disallowed; use a semantic type-* role (max weight 600).',
        });
      }
      if (
        /(?:^|[\s"'`:])text-ui-2xs(?=$|[\s"'`:])/.test(line) &&
        ![...RAW_2XS_ALLOWED_FILES].some((allowed) => normalizedFile.endsWith(allowed))
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/typography-2xs-exception',
          message:
            'text-ui-2xs is reserved for Kbd and dense diff tables; use type-caption/type-body or another role.',
        });
      }
      if (
        /\bborder-l-(?:2|4)\b/.test(line) &&
        /\bborder-l-(?:positive|warning|destructive|info|brand|primary)\b/.test(line)
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-left-accent-border',
          message:
            'Left accent border cards/callouts are retired; use StatusBadge, Alert, or a soft tinted surface.',
        });
      }
      const isBadgeFile =
        relPath.endsWith(join('ui', 'components', 'ui', 'badge.tsx')) ||
        relPath.endsWith(join('ui', 'components', 'status-badge.tsx'));
      if (
        !isBadgeFile &&
        ((/\brounded-full\b/.test(line) && /\bbg-warning\b/.test(line) && /\bmin-w-4\b/.test(line)) ||
          (/\brounded-full\b/.test(line) && /\bpx-1(?:\.5)?\b/.test(line) && /\btext-ui-2xs\b/.test(line)))
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-handrolled-count-pill',
          message: 'Use <Badge size="count"> or <StatusBadge> instead of a hand-rolled count pill.',
        });
      }
      if (/\btext-warning-foreground\b/.test(line) && /\bbg-warning\//.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/warning-contrast',
          message:
            'Use text-warning with bg-warning-soft/border-warning-border instead of low-contrast text-warning-foreground on translucent warning fills.',
        });
      }
      if (!inUiPrimitive && /\bbg-(?:white|black)\b/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-hardcoded-surface',
          message: 'Hardcoded bg-white/bg-black is disallowed; use semantic background/card tokens.',
        });
      }
      if (/\brounded-\[(?!inherit\])[^\]]+\]/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/radius-scale',
          message: 'Arbitrary radius values are retired; use the rounded-sm/md/lg/xl scale.',
        });
      }
      if (inUiPrimitive && /\bhas-\[[^\]]*svg[^\]]*\]:px-/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-has-svg-spacing',
          message:
            'Avoid high-specificity `has-[>svg]:px-*` spacing in CVA definitions; it overrides caller padding utilities.',
        });
      }
      if (inSdkUiSource && /\[data-ui\b/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-host-selector-in-sdk-ui',
          message:
            'SDK UI must not reference host-app `[data-ui=...]` selectors; use a generic contract attribute.',
        });
      }
      if (inSdkUiSource && /\[data-slot=["']?(?:sidebar|inspector|composer)-/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-host-selector-in-sdk-ui',
          message: 'SDK UI must not reference host-app `data-slot` names; use a generic contract attribute.',
        });
      }
      if (
        (inFormalClientUi || inSdkUiSource) &&
        /\b(?:border|divide|ring)-border\/(?:35|40|50|60|70|80)\b/.test(line)
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/semantic-border-tokens',
          message:
            'Use `border-border` or `border-border-subtle` (and divide/ring equivalents) instead of ad-hoc border opacity steps.',
        });
      }
    });
  }

  return violations;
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
    `shadcn lint passed (${summary.primitiveFiles} primitives · ${summary.reusableFiles} shared components · ${summary.consumerFiles} files · ${summary.primitiveCoverage}% primitive gallery coverage · ${summary.reusableCoverage}% shared component gallery coverage · ${summary.templateCoverage}% template gallery coverage · ${summary.workspaceCoverage}% workspace gallery coverage)\n`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
