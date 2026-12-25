/**
 * TypeScript AST walkers and per-source shadcn rule evaluation.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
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
import {
  hasForbiddenColor,
  isAlertRoleValue,
  isBannedHtmlTag,
  isBannedIconImport,
} from '../../web-sdk/src/dev/ui-lint-policy.ts';
import type { LintViolation, SourceLintOptions, SourceLintResult } from './shadcn-types.ts';

/** Pure utility hooks or helper functions exported from component files (not JSX components). */
const NON_COMPONENT_EXPORTS = new Set(['sessionTone', 'useToast']);

export function listTsxFiles(dir: string): string[] {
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

export function addExportedSymbolsFromFile(sourceFile: SourceFile, target: Set<string>): void {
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

export function isReExportOnly(sourceFile: SourceFile): boolean {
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
    if (isStringLiteral(prop.initializer) && isAlertRoleValue(prop.initializer.text)) return true;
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

export function lintSourceFile(
  relPath: string,
  sourceFile: SourceFile,
  options: SourceLintOptions,
): SourceLintResult {
  const violations: LintViolation[] = [];
  const renderedTags = new Set<string>();
  let importsCn = false;
  let hasDataSlot = false;

  const visit = (node: Node): void => {
    if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (isBannedIconImport(spec)) {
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
        if (isBannedHtmlTag(tag)) {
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
      if (node.initializer && isStringLiteral(node.initializer) && hasForbiddenColor(node.initializer.text)) {
        violations.push({
          file: relPath,
          line: lineOf(sourceFile, node.getStart(sourceFile)),
          rule: 'shadcn/no-hardcoded-color',
          message: `Avoid hardcoded color literal in attribute '${attrName}'; use semantic CSS tokens.`,
        });
      }
    }

    if (isStringLiteral(node) && isJsxExpression(node.parent) && hasForbiddenColor(node.text)) {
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
  options: SourceLintOptions,
): SourceLintResult {
  using api = withTypeScriptSpawnShim(() => new API());
  using retained = api.createSourceFile(relPath, sourceText, { scriptKind: ScriptKind.TSX });
  return lintSourceFile(relPath, retained.sourceFile, options);
}
