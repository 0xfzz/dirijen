/**
 * Enforces shadcn/ui consistency and 100% Components Gallery coverage across
 * `@dirijen/web`, and verifies the AST linter catches violations reliably.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  lintFileSource,
  lintShadcn,
  validateComponentsConfig,
  validateDesignContract,
  WEB_ROOT,
} from '../scripts/lint-shadcn.ts';
import { checkTextSizeRatchet } from '../scripts/shadcn-text-ratchet.ts';

test('shadcn lint passes across the entire @dirijen/web client with 100% gallery coverage', () => {
  const result = lintShadcn(WEB_ROOT);
  assert.deepEqual(result.violations, []);
  assert.equal(result.summary.primitiveFiles, 27);
  assert.equal(result.summary.primitiveCoverage, 100);
  assert.equal(result.summary.reusableCoverage, 100);
  assert.equal(result.summary.workspaceCoverage, 100);
  assert.ok(result.summary.exportedPrimitives >= 45, 'expected full set of exported UI primitives');
  assert.ok(result.summary.exportedReusable >= 10, 'expected full set of exported shared components');

  const stdout = execFileSync(process.execPath, [join(WEB_ROOT, 'scripts', 'lint-shadcn.ts')], {
    encoding: 'utf8',
  });
  assert.match(stdout, /100% primitive gallery coverage/);
  assert.match(stdout, /100% shared component gallery coverage/);
  assert.match(stdout, /100% workspace gallery coverage/);
});

test('shadcn lint catches raw HTML controls, raw alerts, hardcoded colors, banned icons, missing gallery items, and invalid primitives', async (t) => {
  const rawHtml = lintFileSource(
    'example.tsx',
    `
    import { Sparkle } from 'lucide-react';
    export function Bad() {
      return (
        <div role="alert" style={{ color: '#ff0000' }} data-color="#00ff00">
          <button type="button"><svg /></button>
          <input type="text" />
          <select />
          <textarea />
          <label htmlFor="x">X</label>
          <hr />
          <Comp.Item title={'#123456'}><Sparkle /></Comp.Item>
        </div>
      );
    }
  `,
    { isPrimitive: false },
  );

  const rules = new Set(rawHtml.violations.map((v) => v.rule));
  assert.ok(rules.has('shadcn/icon-library'));
  assert.ok(rules.has('shadcn/no-raw-primitive'));
  assert.ok(rules.has('shadcn/use-alert-primitive'));
  assert.ok(rules.has('shadcn/no-raw-svg-icon'));
  assert.ok(rules.has('shadcn/no-hardcoded-color'));
  assert.ok(rawHtml.renderedTags.has('Item'));

  const badPrimitive = lintFileSource(
    'src/client/components/ui/bad.tsx',
    `export function BadPrim() { return <div className="p-2" />; }`,
    { isPrimitive: true },
  );
  const primRules = new Set(badPrimitive.violations.map((v) => v.rule));
  assert.ok(primRules.has('shadcn/primitive-cn'));
  assert.ok(primRules.has('shadcn/primitive-data-slot'));

  const dir = await mkdtemp(join(tmpdir(), 'shadcn-lint-cfg-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(validateComponentsConfig(dir).length, 1);

  await writeFile(
    join(dir, 'components.json'),
    JSON.stringify({
      style: 'default',
      iconLibrary: 'lucide',
      tailwind: { baseColor: 'slate', cssVariables: false, prefix: 'pw-' },
      aliases: { components: '~/c', ui: '~/u', utils: '~/x' },
    }),
  );
  assert.equal(validateComponentsConfig(dir).length, 4);

  // Full lintShadcn check on a temp workspace catching uncovered primitive & reusable component in gallery.
  await mkdir(join(dir, 'src', 'client', 'components', 'ui'), { recursive: true });
  await mkdir(join(dir, 'src', 'client', 'gallery'), { recursive: true });
  await writeFile(
    join(dir, 'components.json'),
    JSON.stringify({
      style: 'new-york',
      iconLibrary: 'phosphor',
      tailwind: { baseColor: 'neutral', cssVariables: true, prefix: '' },
      aliases: { components: '@/components', ui: '@/components/ui', utils: '@/lib/utils' },
    }),
  );
  await writeFile(
    join(dir, 'src', 'client', 'components', 'ui', 'widget.tsx'),
    `import { cn } from '@dirijen/web-sdk/ui';
\nexport const Widget = () => <div data-slot="widget" className={cn('p-1')} />;`,
  );
  await writeFile(
    join(dir, 'src', 'client', 'components', 'banner.tsx'),
    `export const Banner = () => <div />;`,
  );
  await writeFile(
    join(dir, 'src', 'client', 'gallery', 'gallery-page.tsx'),
    `export function GalleryPage() { return <div />; }`,
  );

  const missingGallery = lintShadcn(dir);
  assert.equal(missingGallery.summary.primitiveCoverage, 0);
  assert.equal(missingGallery.summary.reusableCoverage, 0);
  assert.equal(missingGallery.violations.filter((v) => v.rule === 'shadcn/gallery-coverage').length, 2);
});

test('design contract catches sub-floor type, shadow sprawl, inset highlights, press translate, stray pulse, and blurred menus', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'design-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const stylesDir = join(dir, 'src', 'client', 'styles');
  const uiDir = join(dir, 'src', 'client', 'components', 'ui');
  await mkdir(stylesDir, { recursive: true });
  await mkdir(uiDir, { recursive: true });

  // 7 shadow tokens (cap is 5), a 10px type token (floor is 11), and an inset white highlight.
  await writeFile(
    join(stylesDir, 'globals.css'),
    `:root {
  --shadow-a: 0 1px 2px rgba(0, 0, 0, 0.1);
  --shadow-b: 0 1px 2px rgba(0, 0, 0, 0.1);
  --shadow-c: 0 1px 2px rgba(0, 0, 0, 0.1);
  --shadow-d: 0 1px 2px rgba(0, 0, 0, 0.1);
  --shadow-e: 0 1px 2px rgba(0, 0, 0, 0.1);
  --shadow-f: 0 1px 2px rgba(0, 0, 0, 0.1);
  --ui-text-2xs: 10px;
  --shadow-glassy: 0 1px 2px rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.9);
}`,
  );
  await writeFile(
    join(uiDir, 'bad.tsx'),
    `export function Bad() {
  return <div data-slot="bad" className="bg-popover text-[10px] text-sm active:scale-95 active:translate-y-[1px] shadow-panel animate-pulse backdrop-blur-md font-mono text-ui-2xs leading-snug tracking-wide uppercase font-bold" />;
}`,
  );

  const rules = new Set(validateDesignContract(dir, undefined, uiDir).map((v) => v.rule));
  assert.ok(rules.has('design/type-floor'));
  assert.ok(rules.has('design/shadow-vocabulary'));
  assert.ok(rules.has('design/no-inset-highlight'));
  assert.ok(rules.has('design/no-press-translate'));
  assert.ok(rules.has('design/coarse-only-scale'));
  assert.ok(rules.has('design/pulse-owner'));
  assert.ok(rules.has('design/no-blur-surface'));
  assert.ok(rules.has('design/ui-type-tokens'));
  assert.ok(rules.has('design/typography-family'));
  assert.ok(rules.has('design/typography-leading'));
  assert.ok(rules.has('design/typography-tracking'));
  assert.ok(rules.has('design/typography-case'));
  assert.ok(rules.has('design/typography-weight'));
  assert.ok(rules.has('design/typography-2xs-exception'));
});

test('oxlintrc override file paths all exist (no stale lint exceptions)', async () => {
  const repoRoot = resolve(WEB_ROOT, '..', '..');
  const configs = [join(repoRoot, '.oxlintrc.json')];
  const pluginsDir = join(repoRoot, 'plugins');
  for (const entry of await readdir(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pluginCfg = join(pluginsDir, entry.name, '.oxlintrc.json');
    if (existsSync(pluginCfg)) configs.push(pluginCfg);
  }

  const stale: string[] = [];
  for (const cfgPath of configs) {
    const raw = await readFile(cfgPath, 'utf8');
    const parsed = JSON.parse(raw) as { overrides?: Array<{ files?: string[] }> };
    const baseDir = dirname(cfgPath);
    for (const override of parsed.overrides ?? []) {
      for (const pattern of override.files ?? []) {
        if (pattern.includes('*') || pattern.includes('?')) continue;
        if (!existsSync(join(baseDir, pattern))) {
          stale.push(`${cfgPath}: ${pattern}`);
        }
      }
    }
  }

  assert.deepEqual(stale, []);
});

test('oxlintrc no-restyle color token classes all exist in globals.css', async () => {
  const repoRoot = resolve(WEB_ROOT, '..', '..');
  const oxRaw = await readFile(join(repoRoot, '.oxlintrc.json'), 'utf8');
  const ox = JSON.parse(oxRaw) as {
    rules?: {
      'shadcn/no-restyle'?: [string, { contracts?: Array<{ allow?: string[] }> }];
    };
  };
  const css = await readFile(join(WEB_ROOT, 'src', 'client', 'styles', 'globals.css'), 'utf8');
  const colorTokens = new Set<string>();
  for (const match of css.matchAll(/--color-([a-z0-9-]+)\s*:/g)) {
    if (match[1]) colorTokens.add(match[1]);
  }
  assert.ok(colorTokens.size >= 50, 'expected @theme color tokens in globals.css');

  const nonColorKeywords = new Set([
    'transparent',
    'inherit',
    'current',
    '0',
    'dashed',
    'solid',
    'dotted',
    'none',
    'collapse',
    'separate',
  ]);
  const missing: string[] = [];
  const contracts = ox.rules?.['shadcn/no-restyle']?.[1]?.contracts ?? [];
  for (const contract of contracts) {
    for (const cls of contract.allow ?? []) {
      if (cls.endsWith('*')) continue;
      const base = cls.split(':').at(-1)?.replace(/\/\*$/, '') ?? '';
      const match = /^(bg|text|border|ring)-([a-z0-9-]+)$/.exec(base);
      if (!match?.[2]) continue;
      const token = match[2];
      if (nonColorKeywords.has(token)) continue;
      if (!colorTokens.has(token)) missing.push(`${cls} (missing --color-${token})`);
    }
  }

  assert.deepEqual(missing, []);
});

test('hand-rolled spinners and alert paragraphs fail, in the host and in plugins', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'shadcn-lint-busy-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const root = join(repo, 'packages', 'web');
  const plugin = join(repo, 'plugins', 'sample', 'src');
  await mkdir(join(root, 'src', 'client'), { recursive: true });
  await mkdir(plugin, { recursive: true });
  await writeFile(
    join(root, 'src', 'client', 'busy.tsx'),
    'export const Busy = () => <CircleNotch className="animate-spin" />;\n',
  );
  await writeFile(
    join(plugin, 'view.tsx'),
    // Split so the fixture's template literal is not read as a placeholder in this file.
    'export const View = ({ id, error }) => (\n  <p\n    id={`$' +
      '{id}-error`}\n    role="alert"\n  >\n    {error}\n  </p>\n);\n',
  );

  const found = validateDesignContract(root, undefined, join(root, 'src', 'client', 'components', 'ui'));
  assert.deepEqual(
    found.map((violation) => [violation.rule, violation.line]),
    [
      ['design/spinner-owner', 1],
      ['design/alert-owner', 2],
    ],
  );
});

test('the raw text-size ratchet allows what is baselined and rejects anything new', () => {
  const baseline = { 'a.tsx': 2 };
  assert.deepEqual(checkTextSizeRatchet({ 'a.tsx': 1 }, baseline), []);
  assert.deepEqual(checkTextSizeRatchet({ 'a.tsx': 2 }, baseline), []);
  assert.deepEqual(
    checkTextSizeRatchet({ 'a.tsx': 3, 'b.tsx': 1 }, baseline).map((violation) => violation.file),
    ['a.tsx', 'b.tsx'],
  );
});
