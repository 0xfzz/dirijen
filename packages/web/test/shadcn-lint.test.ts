/**
 * Enforces shadcn/ui consistency and 100% Components Gallery coverage across
 * `@dirijen/web`, and verifies the AST linter catches violations reliably.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lintFileSource, lintShadcn, validateComponentsConfig, WEB_ROOT } from '../scripts/lint-shadcn.ts';

test('shadcn lint passes across the entire @dirijen/web client with 100% gallery coverage', () => {
  const result = lintShadcn(WEB_ROOT);
  assert.deepEqual(result.violations, []);
  assert.equal(result.summary.primitiveFiles, 22);
  assert.equal(result.summary.primitiveCoverage, 100);
  assert.equal(result.summary.reusableCoverage, 100);
  assert.ok(result.summary.exportedPrimitives >= 45, 'expected full set of exported UI primitives');
  assert.ok(result.summary.exportedReusable >= 10, 'expected full set of exported shared components');

  const stdout = execFileSync(process.execPath, [join(WEB_ROOT, 'scripts', 'lint-shadcn.ts')], {
    encoding: 'utf8',
  });
  assert.match(stdout, /100% primitive gallery coverage/);
  assert.match(stdout, /100% shared component gallery coverage/);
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
