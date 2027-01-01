/**
 * The token-level design contract: type floor, one shadow vocabulary, and the
 * two idioms the audit retired (inset white highlights, translate-on-press).
 * Component rules cannot see any of these, so they get their own pass.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { pluginSourceDirs } from './shadcn-text-ratchet.ts';
import type { LintViolation } from './shadcn-types.ts';

/** Design-contract limits (audit F1/F5/F6/F7) that the component rules cannot see. */
const TYPE_FLOOR_PX = 11;
const MAX_SHADOW_TOKENS = 5;
const INSET_HIGHLIGHT_RE = /inset[^;{}]*rgba\(\s*255\s*,\s*255\s*,\s*255/;
/** `animate-pulse` is reserved for Skeleton; status liveness uses the halo ring. */
const PULSE_ALLOWED_FILES = new Set(['skeleton.tsx']);
/** One busy indicator: `<Spinner>` is the only place that spins an icon. */
const SPIN_ALLOWED_FILES = new Set(['spinner.tsx']);
/** `<Field>` owns the inline error paragraph. */
const ALERT_PARAGRAPH_ALLOWED_FILES = new Set(['field.tsx']);
const ALERT_PARAGRAPH_RE = /<p\b(?:=>|[^>])*?\brole="alert"/g;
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

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts'))) out.push(full);
  }
  return out.sort();
}

function alertParagraphViolations(file: string, relPath: string, source: string): LintViolation[] {
  if (ALERT_PARAGRAPH_ALLOWED_FILES.has(basename(file))) return [];
  return [...source.matchAll(ALERT_PARAGRAPH_RE)].map((match) => ({
    file: relPath,
    line: source.slice(0, match.index).split('\n').length,
    rule: 'design/alert-owner',
    message: 'Use <Field error> or <Alert variant="destructive">, not a <p role="alert">.',
  }));
}

function spinnerViolations(file: string, relPath: string, text: string, line: number): LintViolation[] {
  if (!/\banimate-spin\b|\bCircleNotch\b/.test(text) || SPIN_ALLOWED_FILES.has(basename(file))) return [];
  return [
    {
      file: relPath,
      line,
      rule: 'design/spinner-owner',
      message: 'Use <Spinner> or <LoadingState>; only Spinner spins an icon.',
    },
  ];
}

/** Plugin sources hold prose too ("2–8 uppercase letters"), so only class-bearing lines count there. */
function usesUppercaseUtility(relPath: string, line: string): boolean {
  if (relPath.includes('plugins/') && !/class|cn\(|cva\(/.test(line)) return false;
  return /(?:^|[\s"'`:])uppercase(?=$|[\s"'`:])/.test(line);
}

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
  // Plugins ship beside the host, so they follow the same contract.
  roots.push(...pluginSourceDirs(join(rootDir, '..', '..')));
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
    const source = readFileSync(file, 'utf8');
    violations.push(...alertParagraphViolations(file, relPath, source));
    const lines = source.split('\n');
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
      violations.push(...spinnerViolations(file, relPath, line, index + 1));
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
      if (usesUppercaseUtility(relPath, line)) {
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
      if (!inUiPrimitive && /\bbackdrop-blur(?:-[a-z0-9]+)?\b/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-backdrop-blur',
          message:
            'backdrop-blur-* is disallowed in client surfaces; use opaque semantic tokens (bg-card, bg-popover, bg-sidebar).',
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
      if (inUiPrimitive && /ref=\{[a-zA-Z0-9_.]+\}\s+[^>\n]*\{\.\.\.(?:props|rest|contentProps)/.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'design/no-ref-before-spread',
          message:
            'In ui/ primitives, never place ref={internalRef} before {...props}; use mergeRefs(internalRef, propRef) so caller refs cannot clobber internal DOM effects.',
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
