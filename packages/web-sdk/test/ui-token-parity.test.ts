import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DEFAULT_CONTAINER_SPLIT_MIN_WIDTH as POLICY_SPLIT_MIN_WIDTH } from '../src/client/hooks/hook-policy.ts';
import { DEFAULT_CONTAINER_SPLIT_MIN_WIDTH } from '../src/client/runtime/client-config.ts';
import {
  COMPACT_VIEWPORT_WIDTH,
  SHORT_LANDSCAPE_HEIGHT,
  TOUCH_OR_COMPACT_MEDIA_QUERY,
  WIDE_VIEWPORT_WIDTH,
} from '../src/client/runtime/responsive.ts';
import { TYPOGRAPHY_ROLES } from '../src/ui/lib/typography.ts';
import { cn, UI_SHADOW_TOKENS, UI_TEXT_SIZE_TOKENS } from '../src/ui/lib/utils.ts';

const PLUGIN_TOKENS_CSS_URL = new URL('../src/ui/styles/plugin-tokens.css', import.meta.url);
const MEDIA_STAGE_SOURCE_URL = new URL('../src/ui/components/media-stage.tsx', import.meta.url);

async function readTokensCss(): Promise<string> {
  return readFile(PLUGIN_TOKENS_CSS_URL, 'utf8');
}

function customPropertyValue(css: string, prop: string): string | undefined {
  const match = css.match(new RegExp(`${prop}:\\s*([^;]+);`));
  return match?.[1]?.trim();
}

function touchOrCompactMediaQuery(css: string): string | undefined {
  const match = css.match(/@custom-variant\s+touch-or-compact\s*\{\s*@media\s+([^{]+)\{/);
  return match?.[1]?.replace(/\s+/g, ' ').trim();
}

test('responsive breakpoint constants match plugin-tokens.css tokens and custom variants', async () => {
  const css = await readTokensCss();

  assert.equal(customPropertyValue(css, '--breakpoint-compact'), `${COMPACT_VIEWPORT_WIDTH + 1}px`);
  assert.equal(customPropertyValue(css, '--breakpoint-wide'), `${WIDE_VIEWPORT_WIDTH}px`);
  assert.equal(touchOrCompactMediaQuery(css), TOUCH_OR_COMPACT_MEDIA_QUERY);
  assert.match(css, new RegExp(`\\(max-width:\\s*${COMPACT_VIEWPORT_WIDTH}px\\)`));
  assert.match(
    css,
    new RegExp(
      `@custom-variant\\s+short-landscape\\s*\\(@media\\s+\\(max-height:\\s*${SHORT_LANDSCAPE_HEIGHT}px\\)\\s+and\\s+\\(orientation:\\s*landscape\\)\\)`,
    ),
  );
  assert.match(css, /@custom-variant\s+coarse\s+\(@media\s+\(pointer:\s*coarse\)\)/);
});

test('media-stage responsive padding matches the shared container-split threshold', async () => {
  assert.equal(DEFAULT_CONTAINER_SPLIT_MIN_WIDTH, POLICY_SPLIT_MIN_WIDTH);
  const source = await readFile(MEDIA_STAGE_SOURCE_URL, 'utf8');
  assert.ok(source.includes(`@min-[${DEFAULT_CONTAINER_SPLIT_MIN_WIDTH}px]/workbench:p-4`));
});

test('typography role registry matches plugin-tokens.css type utilities', async () => {
  const css = await readTokensCss();
  const cssUtilities = [...css.matchAll(/@utility\s+(type-[a-z0-9-]+)\s*\{/g)]
    .map((match) => match[1])
    .sort();
  const roleClasses = Object.values(TYPOGRAPHY_ROLES).sort();
  assert.deepEqual(cssUtilities, roleClasses);
});

test('tailwind-merge token groups match plugin-tokens.css theme tokens', async () => {
  const css = await readTokensCss();

  const cssTextTokens = [
    ...new Set([...css.matchAll(/--text-ui-([a-z0-9-]+):/g)].map((match) => `ui-${match[1]}`)),
  ].sort();
  assert.deepEqual(cssTextTokens, [...UI_TEXT_SIZE_TOKENS].sort());

  const cssShadowTokens = [
    ...new Set([...css.matchAll(/--shadow-(elev-[a-z0-9-]+):/g)].map((match) => match[1])),
  ].sort();
  assert.deepEqual(cssShadowTokens, [...UI_SHADOW_TOKENS].sort());

  assert.equal(cn('text-ui-xs', 'text-ui-sm'), 'text-ui-sm');
  assert.equal(cn('text-ui-xs', 'text-foreground'), 'text-ui-xs text-foreground');
  assert.equal(cn('shadow-elev-1', 'shadow-elev-2'), 'shadow-elev-2');
});
