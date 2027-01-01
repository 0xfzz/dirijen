import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TYPOGRAPHY_ROLES, typographyClass } from '@dirijen/web-sdk/ui';

const HERE = dirname(fileURLToPath(import.meta.url));
const GLOBALS_CSS = join(HERE, '..', 'src', 'client', 'styles', 'globals.css');
const PLUGIN_TOKENS_CSS = join(HERE, '..', '..', 'web-sdk', 'src', 'ui', 'styles', 'plugin-tokens.css');

test('host and plugin contracts wire both font tokens and the code leading token', async () => {
  const globals = await readFile(GLOBALS_CSS, 'utf8');
  const pluginTokens = await readFile(PLUGIN_TOKENS_CSS, 'utf8');

  for (const css of [globals, pluginTokens]) {
    assert.match(css, /--font-sans:\s*var\(--ui-font-sans\)/);
    assert.match(css, /--font-mono:\s*var\(--ui-font-mono\)/);
    assert.match(css, /--leading-ui-code:\s*var\(--ui-leading-code\)/);
  }

  assert.match(
    globals,
    /--ui-font-sans:\s*"Inter",\s*system-ui,\s*-apple-system,\s*"Segoe UI",\s*Roboto,\s*"Helvetica Neue",\s*sans-serif;/,
  );
  assert.match(globals, /--ui-font-mono:\s*ui-monospace,\s*"SF Mono",\s*Menlo,\s*Consolas,\s*monospace;/);
  assert.match(globals, /--ui-leading-code:\s*1\.6;/);
  assert.match(globals, /body\s*\{[^}]*@apply\s+bg-background\s+font-sans\s+text-foreground;/s);
});

test('every semantic typography role is declared in the host and plugin stylesheets', async () => {
  const globals = await readFile(GLOBALS_CSS, 'utf8');
  const pluginTokens = await readFile(PLUGIN_TOKENS_CSS, 'utf8');

  for (const [role, className] of Object.entries(TYPOGRAPHY_ROLES)) {
    assert.equal(className, `type-${role}`);
    assert.equal(typographyClass(role as keyof typeof TYPOGRAPHY_ROLES), className);
    assert.match(globals, new RegExp(`\\.${className}\\s*\\{`), `globals.css is missing .${className}`);
    assert.match(
      pluginTokens,
      new RegExp(`@utility ${className}\\s*\\{`),
      `plugin-tokens.css is missing @utility ${className}`,
    );
  }
});

test('monospace is reserved for the code roles, in the host and plugin stylesheets', async () => {
  const sheets = [
    [await readFile(GLOBALS_CSS, 'utf8'), /\.(type-[\w-]+)\s*\{([^}]*)\}/g],
    [await readFile(PLUGIN_TOKENS_CSS, 'utf8'), /@utility (type-[\w-]+)\s*\{([^}]*)\}/g],
  ] as const;

  for (const [css, rule] of sheets) {
    const mono = [...css.matchAll(rule)]
      .filter(([, , body]) => body?.includes('--ui-font-mono'))
      .map(([, name]) => name);
    assert.deepEqual([...new Set(mono)].sort(), ['type-code', 'type-code-inline', 'type-code-prose']);
  }
});
