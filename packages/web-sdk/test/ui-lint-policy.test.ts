import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BANNED_HTML_TAGS,
  BANNED_ICON_PACKAGES,
  COLOR_LITERAL_RE,
  FORBIDDEN_COLORS,
  hasForbiddenColor,
  isAlertRoleValue,
  isBannedHtmlTag,
  isBannedIconImport,
  isCustomGraphicSlotValue,
  isLintableTsFile,
  isUiPrimitivePath,
  isVisualColorAttribute,
  lintSourceWithRegex,
  shouldSkipLintEntry,
  type UiLintPolicyViolation,
} from '../src/dev/ui-lint-policy.ts';

test('ui lint policy exposes the single-source predicates used across linters', () => {
  assert.equal(COLOR_LITERAL_RE, FORBIDDEN_COLORS);
  assert.equal(isBannedHtmlTag('button'), true);
  assert.equal(isBannedHtmlTag('div'), false);
  assert.equal(BANNED_HTML_TAGS.has('dialog'), true);
  assert.equal(isBannedIconImport('lucide-react'), true);
  assert.equal(isBannedIconImport('@heroicons/react/24/outline'), true);
  assert.equal(isBannedIconImport('@phosphor-icons/react'), false);
  assert.equal(BANNED_ICON_PACKAGES.has('react-icons'), true);
  assert.equal(hasForbiddenColor('#fff'), true);
  assert.equal(hasForbiddenColor('rgb(0, 0, 0)'), true);
  assert.equal(hasForbiddenColor('bg-primary'), false);
  assert.equal(isVisualColorAttribute('className'), true);
  assert.equal(isVisualColorAttribute('fill'), true);
  assert.equal(isVisualColorAttribute('title'), false);
  assert.equal(isAlertRoleValue('alert'), true);
  assert.equal(isAlertRoleValue('status'), false);
  assert.equal(isCustomGraphicSlotValue('custom-graphic'), true);
  assert.equal(isCustomGraphicSlotValue('icon'), false);
  assert.equal(isUiPrimitivePath('src/client/components/ui/card.tsx'), true);
  assert.equal(isUiPrimitivePath('src/client/components/card.tsx'), false);
  assert.equal(shouldSkipLintEntry('node_modules'), true);
  assert.equal(shouldSkipLintEntry('src'), false);
  assert.equal(isLintableTsFile('a.tsx'), true);
  assert.equal(isLintableTsFile('a.css'), false);
});

test('ui lint regex fallback reports shared raw-element, color, and primitive rules', () => {
  const violations: UiLintPolicyViolation[] = [];
  lintSourceWithRegex(
    'src/consumer.tsx',
    [
      "import { Home } from 'lucide-react';",
      'export const C = () => (',
      '  <div role="alert" className="#ff00ff">',
      '    <button type="button" />',
      '    <svg />',
      '  </div>',
      ');',
    ].join('\n'),
    false,
    violations,
  );
  const rules = new Set(violations.map((entry) => entry.rule));
  assert.ok(rules.has('shadcn/no-raw-primitive'));
  assert.ok(rules.has('shadcn/use-alert-primitive'));
  assert.ok(rules.has('shadcn/no-raw-svg-icon'));
  assert.ok(rules.has('shadcn/no-hardcoded-color'));

  const primitiveViolations: UiLintPolicyViolation[] = [];
  lintSourceWithRegex(
    'src/components/ui/card.tsx',
    'export const C = () => <div />;',
    true,
    primitiveViolations,
  );
  const primitiveRules = new Set(primitiveViolations.map((entry) => entry.rule));
  assert.ok(primitiveRules.has('shadcn/primitive-cn'));
  assert.ok(primitiveRules.has('shadcn/primitive-data-slot'));
});
