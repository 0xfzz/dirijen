/**
 * Compile the web server, the built-in adapters and the bundled plugins into
 * one program with bytecode (`bun run build:server`).
 *
 * The program belongs to this checkout: it reads `public/`, manifests and skill
 * files from disk, and every module sees the `import.meta.url` of the source
 * file it was built from. `bun server.ts` keeps running from source.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '../..');
const OUT_DIR = join(WEB, 'dist');
const OUTFILE = join(OUT_DIR, 'dirijen-web');
const GENERATED = join(OUT_DIR, 'generated');

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const specifier = (path) => JSON.stringify(relative(GENERATED, path));

/** Server entry modules to compile in: each built-in adapter and bundled plugin. */
async function hostModules() {
  const found = [];
  for (const name of await readdir(join(REPO, 'packages'))) {
    const dir = join(REPO, 'packages', name);
    if (!existsSync(join(dir, 'dirijen.adapter.json'))) continue;
    const pkg = await readJson(join(dir, 'package.json'));
    if (pkg.dirijenExample === true) continue;
    const manifest = await readJson(join(dir, 'dirijen.adapter.json'));
    found.push(join(dir, manifest.entry ?? pkg.exports?.['.'] ?? 'src/index.ts'));
  }
  for (const name of await readdir(join(REPO, 'plugins'))) {
    const dir = join(REPO, 'plugins', name);
    if (!existsSync(join(dir, 'dirijen.plugin.json'))) continue;
    const entry = (await readJson(join(dir, 'dirijen.plugin.json'))).server;
    if (entry === undefined) continue;
    const path = join(dir, entry);
    if (!existsSync(path)) throw new Error(`build the plugins first: ${relative(REPO, path)} is missing`);
    found.push(path);
  }
  return found;
}

/** `@dirijen/web-sdk` entry points that a plugin installed by a user may import. */
async function sdkEntries() {
  const dir = join(REPO, 'packages', 'web-sdk');
  const { exports } = await readJson(join(dir, 'package.json'));
  return (
    Object.entries(exports)
      // Browser entries stay on disk: a server has no use for React and the icons.
      .filter(
        ([key, path]) =>
          !key.includes('*') && !/^\.\/(?:dev|ui|client)(?:\/|$)/.test(key) && /\.tsx?$/.test(path),
      )
      .map(([key, path]) => [`@dirijen/web-sdk${key.slice(1)}`, join(dir, path)])
  );
}

async function writeEntry() {
  await rm(GENERATED, { recursive: true, force: true });
  await mkdir(GENERATED, { recursive: true });
  // Evaluated before every other module, which asks it where its source was.
  await writeFile(
    join(GENERATED, 'prelude.ts'),
    `import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The checkout the program was built in: it sits at <root>/packages/web/dist. */
export const ROOT = resolve(dirname(process.execPath), '../../..');
Object.assign(globalThis, {
  __dirijenSourceUrl: (path: string) => pathToFileURL(join(ROOT, path)).href,
  // For import.meta.resolve: from the source file's folder, not inside the program.
  __dirijenResolve: (specifier: string, parent: string) =>
    pathToFileURL(Bun.resolveSync(specifier, dirname(fileURLToPath(parent)))).href,
});
`,
  );
  const modules = (await hostModules()).map(
    (path) => `    [join(ROOT, ${JSON.stringify(relative(REPO, path))})]: () => import(${specifier(path)}),`,
  );
  const packages = (await sdkEntries()).map(
    ([name, path]) => `    ${JSON.stringify(name)}: () => import(${specifier(path)}),`,
  );
  const entry = join(GENERATED, 'main.ts');
  await writeFile(
    entry,
    `import { ROOT } from './prelude.ts';
import { join } from 'node:path';
import { embedModules } from ${specifier(join(REPO, 'packages/platform/src/embedded.ts'))};

const [script, ...rest] = process.argv.slice(2);
if (script !== undefined && /\\.(?:ts|mjs|js)$/.test(script)) {
  // The host starts helpers as \`<execPath> script.ts …\`; run them from source.
  process.argv = [process.execPath, script, ...rest];
  await import(script);
} else {
  embedModules({
    builtAtMs: ${Date.now()},
    modules: {
${modules.join('\n')}
    },
    packages: {
${packages.join('\n')}
    },
  });
  // \`server.ts\` starts only when it is the script being run.
  process.argv[1] = join(ROOT, 'packages/web/server.ts');
  await import(${specifier(join(WEB, 'server.ts'))});
}
`,
  );
  return entry;
}

/** Give every source module the `import.meta.url` it has when run from disk. */
const sourceUrls = {
  name: 'dirijen-source-urls',
  setup(build) {
    build.onLoad({ filter: /\.(?:ts|tsx|js|mjs)$/ }, async (args) => {
      const path = relative(REPO, args.path);
      if (path.includes('node_modules') || path.startsWith('..') || path.includes('dist/generated')) {
        return undefined;
      }
      const source = await readFile(args.path, 'utf8');
      if (!/import\.meta\.(?:url|resolve)/.test(source)) return undefined;
      const url = `__dirijenSourceUrl(${JSON.stringify(path)})`;
      return {
        contents: source
          // One argument resolves from this file; a second one names the parent.
          .replace(/import\.meta\.resolve\(([^,()]+)\)/g, `__dirijenResolve($1, ${url})`)
          .replace(/import\.meta\.resolve\(([^,()]+),\s*/g, '__dirijenResolve($1, ')
          .replaceAll('import.meta.url', url),
        loader: args.path.endsWith('.tsx') ? 'tsx' : args.path.endsWith('.ts') ? 'ts' : 'js',
      };
    });
  },
};

/**
 * Native image codec, used only to resize attachments: 70 MB of Skia for both C
 * libraries if compiled in, so it is required from the checkout on first use.
 */
const nativeFromDisk = {
  name: 'dirijen-native-from-disk',
  setup(build) {
    build.onResolve({ filter: /^@napi-rs\/canvas$/ }, (args) => ({
      path: args.path,
      namespace: 'from-disk',
    }));
    build.onLoad({ filter: /.*/, namespace: 'from-disk' }, (args) => ({
      contents: `const { createRequire } = require('node:module');
module.exports = createRequire(__dirijenSourceUrl('packages/platform/package.json'))(${JSON.stringify(args.path)});`,
      loader: 'js',
    }));
  },
};

export async function buildServer() {
  const result = await Bun.build({
    entrypoints: [await writeEntry()],
    // Scripts read from disk resolve workspace packages by their `package.json`.
    compile: { outfile: OUTFILE, autoloadPackageJson: true, autoloadTsconfig: true },
    target: 'bun',
    format: 'esm',
    bytecode: true,
    splitting: true,
    minify: true,
    plugins: [nativeFromDisk, sourceUrls],
    throw: false,
  });
  if (!result.success) throw new Error(result.logs.map(String).join('\n'));
  return OUTFILE;
}

if (import.meta.main) {
  const started = Date.now();
  const path = await buildServer();
  const { size } = Bun.file(path);
  process.stdout.write(
    `built ${relative(REPO, path)} (${(size / 1e6).toFixed(0)} MB) in ${Date.now() - started} ms\n`,
  );
}
