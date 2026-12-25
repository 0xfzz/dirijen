/**
 * Brand and theme-color single-source parity:
 * `@dirijen/web-sdk` contracts drive index.html + PWA manifest via build.mjs,
 * and globals.css `--background` matches the same theme-color constants.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { APP_NAME, APP_THEME_COLORS, APP_VERSION } from '@dirijen/web-sdk/contracts';

const require = createRequire(import.meta.url);
const { renderBrandTemplate } = require('../build.mjs') as {
  renderBrandTemplate(template: string): string;
};

const ROOT = new URL('..', import.meta.url);

async function read(path: string): Promise<string> {
  return readFile(new URL(path, ROOT), 'utf8');
}

function cssTokenValues(css: string, token: string): string[] {
  return [...css.matchAll(new RegExp(`${token}:\\s*([^;]+);`, 'g'))].map((match) => match[1]?.trim() ?? '');
}

test('index.html and PWA manifest templates render brand constants from one source', async () => {
  const indexTemplate = await read('index.html');
  const manifestTemplate = await read('src/client/pwa/manifest.webmanifest');
  assert.match(indexTemplate, /__DIRIJEN_APP_NAME__/);
  assert.match(indexTemplate, /__DIRIJEN_THEME_COLOR_LIGHT__/);
  assert.match(indexTemplate, /__DIRIJEN_THEME_COLOR_DARK__/);
  assert.match(manifestTemplate, /__DIRIJEN_APP_NAME__/);
  assert.match(manifestTemplate, /__DIRIJEN_THEME_COLOR_DARK__/);

  const html = renderBrandTemplate(indexTemplate);
  assert.match(html, new RegExp(`<title>${APP_NAME}</title>`));
  assert.ok(html.includes(`<meta name="application-name" content="${APP_NAME}" />`));
  assert.ok(
    html.includes(
      `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${APP_THEME_COLORS.light}" />`,
    ),
  );
  assert.ok(
    html.includes(
      `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${APP_THEME_COLORS.dark}" />`,
    ),
  );
  assert.doesNotMatch(html, /__DIRIJEN_(?:APP_NAME|THEME_COLOR_LIGHT|THEME_COLOR_DARK)__/);

  const manifest = JSON.parse(renderBrandTemplate(manifestTemplate)) as {
    readonly name: string;
    readonly short_name: string;
    readonly background_color: string;
    readonly theme_color: string;
  };
  assert.equal(manifest.name, APP_NAME);
  assert.equal(manifest.short_name, APP_NAME);
  assert.equal(manifest.background_color, APP_THEME_COLORS.dark);
  assert.equal(manifest.theme_color, APP_THEME_COLORS.dark);

  assert.throws(
    () => renderBrandTemplate('<p>__DIRIJEN_APP_NAME__ __DIRIJEN_APP_NAME</p>'),
    /unresolved brand template tokens/,
  );
});

test('globals.css --background matches the shared theme-color constants', async () => {
  const css = await read('src/client/styles/globals.css');
  const backgrounds = cssTokenValues(css, '--background');
  assert.ok(backgrounds.length >= 2, 'globals.css declares light and dark --background');
  assert.equal(backgrounds[0], APP_THEME_COLORS.light);
  assert.equal(backgrounds[1], APP_THEME_COLORS.dark);
});

test('built-in web manifest and HTML keep the shared app version contract available', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
});
