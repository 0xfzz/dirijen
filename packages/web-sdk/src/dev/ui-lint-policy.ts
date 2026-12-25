/**
 * Pure UI lint rules shared by the TypeScript-AST and regex fallback linters.
 *
 * The linter module owns filesystem walking and compiler loading; every rule
 * predicate and the whole regex fallback live here so rule behavior can be
 * tested and modeled without Node/TypeScript.
 */

export interface UiLintPolicyViolation {
  readonly file: string;
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
}

export const BANNED_HTML_TAGS = new Set([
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

export const BANNED_ICON_PACKAGES = new Set([
  'lucide-react',
  '@heroicons/react',
  'react-icons',
  '@radix-ui/react-icons',
]);

export const FORBIDDEN_COLORS = /(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\brgba?\s*\()/;

/** Alias used by the host shadcn linter parity checks. */
export const COLOR_LITERAL_RE = FORBIDDEN_COLORS;

export const VISUAL_COLOR_ATTRS = new Set([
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

export function isBannedHtmlTag(tag: string): boolean {
  return BANNED_HTML_TAGS.has(tag);
}

export function isBannedIconImport(specifier: string): boolean {
  return (
    BANNED_ICON_PACKAGES.has(specifier) ||
    [...BANNED_ICON_PACKAGES].some((pkg) => specifier.startsWith(`${pkg}/`))
  );
}

export function hasForbiddenColor(text: string): boolean {
  return FORBIDDEN_COLORS.test(text);
}

export function isVisualColorAttribute(name: string): boolean {
  return VISUAL_COLOR_ATTRS.has(name.toLowerCase());
}

/** Whether a `role` attribute value requires the Alert primitive instead of a raw div. */
export function isAlertRoleValue(value: string | undefined): boolean {
  return value === 'alert';
}

/** Whether an SVG `data-slot` value opts into a custom graphic rather than an icon. */
export function isCustomGraphicSlotValue(value: string | undefined): boolean {
  return value === 'custom-graphic';
}

export function isUiPrimitivePath(relativePath: string): boolean {
  const normalizedRel = relativePath.replace(/\\/g, '/');
  return /(?:^|\/)components\/ui\//.test(normalizedRel);
}

export function shouldSkipLintEntry(name: string): boolean {
  return name === 'node_modules' || name === 'dist';
}

export function isLintableTsFile(name: string): boolean {
  return name.endsWith('.tsx') || name.endsWith('.ts');
}

export function lintSourceWithRegex(
  rel: string,
  source: string,
  isPrimitive: boolean,
  violations: UiLintPolicyViolation[],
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
      const alertRole = /<div\b[^>]*\brole\s*=\s*["']([^"']+)["']/.exec(line);
      if (alertRole !== null && isAlertRoleValue(alertRole[1])) {
        violations.push({
          file: rel,
          rule: 'shadcn/use-alert-primitive',
          message: 'Use <Alert> instead of raw <div role="alert">.',
          line: index + 1,
        });
      }
    }
    if (hasForbiddenColor(line)) {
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
