/**
 * Fails when a plugin's server entry pulls in browser UI code. One helper
 * imported from a package root once made the server load React, Radix and
 * thousands of icon files at start.
 *
 * Usage: bun scripts/check-server-bundles.ts [--self-test]
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const PLUGINS = join(ROOT, 'plugins');

const FORBIDDEN =
  /(^|\/node_modules\/)(react|react-dom|@phosphor-icons|@radix-ui)(\/|$)|^@dirijen\/web-sdk\/(ui|client)(\/|$)|\/web-sdk\/src\/(ui|client)\//;

export const isUiModule = (path: string): boolean => FORBIDDEN.test(path);

function selfTest(): void {
  const ui = [
    'react',
    'react/jsx-runtime',
    '@dirijen/web-sdk/ui',
    '@dirijen/web-sdk/client/plugins/react',
    '../../node_modules/@phosphor-icons/react/dist/csr/Circle.es.js',
  ];
  const server = ['@dirijen/web-sdk', '@dirijen/web-sdk/server', 'src/server.ts', 'reactive-store'];
  const wrong = [...ui.filter((path) => !isUiModule(path)), ...server.filter(isUiModule)];
  if (wrong.length > 0) throw new Error(`self-test failed for: ${wrong.join(', ')}`);
}

/** UI modules reachable from one server entry, each with the file that imports it. */
async function uiImports(entry: string): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'bun',
    // The host provides these; their imports are still listed in the metafile.
    external: ['react', 'react-dom', '@dirijen/web-sdk', '@dirijen/web-sdk/*'],
    metafile: true,
    throw: false,
  });
  if (!result.success) {
    throw new Error(`cannot bundle ${entry}: ${result.logs.map(String).join('; ')}`);
  }
  const found: string[] = [];
  for (const [input, details] of Object.entries(result.metafile?.inputs ?? {})) {
    for (const { path } of details.imports) {
      if (isUiModule(path)) found.push(`${input} -> ${path}`);
    }
  }
  return found;
}

selfTest();
if (process.argv.includes('--self-test')) process.exit(0);

let checked = 0;
const failures: string[] = [];
for (const plugin of readdirSync(PLUGINS)) {
  const entry = join(PLUGINS, plugin, 'src', 'server.ts');
  if (!existsSync(entry)) continue;
  checked += 1;
  failures.push(...(await uiImports(entry)).map((line) => `plugins/${plugin}: ${line}`));
}
if (failures.length > 0) {
  console.error(
    `Server bundles must not load UI code; import a server-safe entry instead:\n  ${failures.slice(0, 20).join('\n  ')}`,
  );
  process.exit(1);
}
console.log(`Server bundles OK: ${checked} plugin server(s) load no UI code.`);
