import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

export interface LintPluginUiOptions {
  readonly root?: string;
  readonly files?: readonly string[];
  readonly disableTypeScriptAst?: boolean;
}

export interface LintPluginUiViolation {
  readonly file: string;
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
}

export interface LintPluginUiResult {
  readonly ok: boolean;
  readonly violations: readonly LintPluginUiViolation[];
}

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
const FORBIDDEN_COLORS = /(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\brgba?\s*\()/;
const VISUAL_COLOR_ATTRS = new Set([
  'classname',
  'class',
  'style',
  'color',
  'fill',
  'stroke',
  'stopcolor',
  'floodcolor',
  'lightingcolor',
  'bg',
  'backgroundcolor',
  'bordercolor',
]);

function hasAttrNamed(
  ts: typeof import('typescript'),
  node: import('typescript').JsxOpeningLikeElement,
  sf: import('typescript').SourceFile,
  attr: string,
  expected?: string,
): boolean {
  return node.attributes.properties.some((prop) => {
    if (!ts.isJsxAttribute(prop) || prop.name.getText(sf) !== attr) return false;
    if (expected === undefined) return true;
    return (
      prop.initializer !== undefined &&
      ts.isStringLiteral(prop.initializer) &&
      prop.initializer.text === expected
    );
  });
}

function walkPluginTsFiles(dir: string, root: string, out: string[]): void {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPluginTsFiles(full, root, out);
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      const rel = full.slice(root.length + 1).replace(/\\/g, '/');
      out.push(rel);
    }
  }
}

export function tryLoadTypeScript(
  root: string,
  bases: readonly string[] = [join(root, 'package.json'), import.meta.url],
): typeof import('typescript') | null {
  for (const base of bases) {
    try {
      return createRequire(base)('typescript') as typeof import('typescript');
    } catch {
      // Try next resolution root.
    }
  }
  return null;
}

function lintSourceWithTypeScript(
  ts: typeof import('typescript'),
  rel: string,
  source: string,
  isPrimitive: boolean,
  violations: LintPluginUiViolation[],
): void {
  const kind = rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, kind);
  let importsCn = false;
  let hasDataSlot = false;
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  const visit = (node: import('typescript').Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (BANNED_ICON_PACKAGES.has(spec) || [...BANNED_ICON_PACKAGES].some((p) => spec.startsWith(`${p}/`))) {
        violations.push({
          file: rel,
          rule: 'shadcn/icon-library',
          message: `Forbidden icon import '${spec}' — use '@phosphor-icons/react' only.`,
          line: lineOf(node.getStart(sf)),
        });
      }
      if (
        spec === '@dirijen/web-sdk/ui' ||
        spec === '@dirijen/web-sdk/ui/utils' ||
        spec.endsWith('lib/utils.ts')
      ) {
        importsCn = true;
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      if (!isPrimitive) {
        if (BANNED_HTML_TAGS.has(tag)) {
          violations.push({
            file: rel,
            rule: 'shadcn/no-raw-primitive',
            message: `Raw <${tag}> is disallowed outside ui/ primitives; use @dirijen/web-sdk/ui components.`,
            line: lineOf(node.getStart(sf)),
          });
        }
        if (tag === 'div') {
          const hasRoleAlert = node.attributes.properties.some(
            (attr) =>
              ts.isJsxAttribute(attr) &&
              attr.name.getText(sf) === 'role' &&
              attr.initializer !== undefined &&
              ts.isStringLiteral(attr.initializer) &&
              attr.initializer.text === 'alert',
          );
          if (hasRoleAlert) {
            violations.push({
              file: rel,
              rule: 'shadcn/use-alert-primitive',
              message: 'Use <Alert> instead of raw <div role="alert">.',
              line: lineOf(node.getStart(sf)),
            });
          }
        }
        if (tag === 'svg') {
          const isCustomGraphic = hasAttrNamed(ts, node, sf, 'data-slot', 'custom-graphic');
          if (!isCustomGraphic) {
            violations.push({
              file: rel,
              rule: 'shadcn/no-raw-svg-icon',
              message:
                'Raw <svg> is disallowed; use @phosphor-icons/react components (or mark diagrams with data-slot="custom-graphic").',
              line: lineOf(node.getStart(sf)),
            });
          }
        }
      }
    }

    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sf);
      if (attrName === 'data-slot') hasDataSlot = true;
      if (
        VISUAL_COLOR_ATTRS.has(attrName.toLowerCase()) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        FORBIDDEN_COLORS.test(node.initializer.text)
      ) {
        violations.push({
          file: rel,
          rule: 'shadcn/no-hardcoded-color',
          message: `Avoid hardcoded color literal in '${attrName}'; use semantic CSS tokens.`,
          line: lineOf(node.getStart(sf)),
        });
      }
    }

    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      !ts.isImportDeclaration(node.parent) &&
      FORBIDDEN_COLORS.test(node.text)
    ) {
      let inVisualContext = false;
      let cur: import('typescript').Node | undefined = node.parent;
      while (cur !== undefined) {
        if (ts.isJsxAttribute(cur) && VISUAL_COLOR_ATTRS.has(cur.name.getText(sf).toLowerCase())) {
          inVisualContext = true;
          break;
        }
        if (ts.isCallExpression(cur) && cur.expression.getText(sf) === 'cn') {
          inVisualContext = true;
          break;
        }
        if (ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur)) {
          break;
        }
        cur = cur.parent;
      }
      if (inVisualContext) {
        violations.push({
          file: rel,
          rule: 'shadcn/no-hardcoded-color',
          message: 'Avoid hardcoded color literal; use semantic CSS tokens.',
          line: lineOf(node.getStart(sf)),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (isPrimitive) {
    if (!importsCn) {
      violations.push({
        file: rel,
        rule: 'shadcn/primitive-cn',
        message: 'UI primitive must import cn() from @dirijen/web-sdk/ui or lib/utils.ts',
        line: 1,
      });
    }
    if (!hasDataSlot) {
      violations.push({
        file: rel,
        rule: 'shadcn/primitive-data-slot',
        message: 'UI primitive must expose data-slot="..."',
        line: 1,
      });
    }
  }
}

function lintSourceWithRegex(
  rel: string,
  source: string,
  isPrimitive: boolean,
  violations: LintPluginUiViolation[],
): void {
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!isPrimitive) {
      for (const tag of BANNED_HTML_TAGS) {
        if (new RegExp(`<${tag}(?:\\s|>|$)`).test(line)) {
          violations.push({
            file: rel,
            rule: 'shadcn/no-raw-primitive',
            message: `Raw <${tag}> is disallowed outside ui/ primitives; use @dirijen/web-sdk/ui components.`,
            line: index + 1,
          });
        }
      }
      if (/<svg(?:\s|>|$)/.test(line)) {
        violations.push({
          file: rel,
          rule: 'shadcn/no-raw-svg-icon',
          message: 'Raw <svg> is disallowed; use @phosphor-icons/react components.',
          line: index + 1,
        });
      }
    }
    if (FORBIDDEN_COLORS.test(line)) {
      violations.push({
        file: rel,
        rule: 'shadcn/no-hardcoded-color',
        message: 'Avoid hardcoded color literals; use semantic CSS tokens.',
        line: index + 1,
      });
    }
  });
  if (isPrimitive && !source.includes('data-slot')) {
    violations.push({
      file: rel,
      rule: 'shadcn/primitive-data-slot',
      message: 'expected at least one data-slot attribute',
      line: 1,
    });
  }
  if (isPrimitive && !source.includes('cn(')) {
    violations.push({
      file: rel,
      rule: 'shadcn/primitive-cn',
      message: 'expected cn() usage',
      line: 1,
    });
  }
}

/** Static AST linter enforcing `@dirijen/web-sdk/ui` primitive, token, and icon rules on plugin UI sources. */
export function lintPluginUi(options: LintPluginUiOptions | string = {}): LintPluginUiResult {
  const opts = typeof options === 'string' ? { root: options } : options;
  const root = resolve(opts.root ?? process.cwd());
  let files: string[];
  if (opts.files !== undefined) {
    files = [...opts.files];
  } else {
    files = [];
    const srcDir = resolve(root, 'src');
    if (existsSync(srcDir)) {
      walkPluginTsFiles(srcDir, root, files);
    }
    if (files.length === 0) {
      files = ['src/client.tsx', 'src/client.ts', 'src/ui.tsx'];
    }
  }

  const ts = opts.disableTypeScriptAst ? null : tryLoadTypeScript(root);
  const violations: LintPluginUiViolation[] = [];

  for (const relative of files) {
    const file = resolve(root, relative);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, 'utf8');
    const normalizedRel = relative.replace(/\\/g, '/');
    const isPrimitive = /(?:^|\/)components\/ui\//.test(normalizedRel);

    if (ts !== null) {
      lintSourceWithTypeScript(ts, normalizedRel, source, isPrimitive, violations);
    } else {
      lintSourceWithRegex(normalizedRel, source, isPrimitive, violations);
    }
  }

  return { ok: violations.length === 0, violations };
}
