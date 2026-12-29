import { resolve } from 'node:path';
import { watchPlugin } from '../src/dev/index.ts';
import { readPluginManifestResult } from '../src/plugins/manifest-reader.ts';

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const root = resolve(
  readArg('--root') ??
    process.argv.find((a) => !a.startsWith('-') && a !== process.argv[0] && a !== process.argv[1]) ??
    process.cwd(),
);
const serverUrl = readArg('--server') ?? process.env.DIRIJEN_DEV_SERVER;
const watchMode = process.argv.includes('--watch');
const manifest = (await readPluginManifestResult(root)).manifest;
if (manifest) console.log(`[plugin:dev] ${manifest.id} (${manifest.displayName})`);

if (!watchMode) {
  const { buildPlugin } = await import('../src/dev/index.ts');
  const res = await buildPlugin({ root });
  if (!res.ok) {
    console.error(res.error ?? 'plugin build failed');
    process.exit(1);
  }
  console.log(`[plugin:dev] built ${res.files.join(', ')}`);
  process.exit(0);
}

console.log(`[plugin:dev] watching ${root}/src...`);
const handle = await watchPlugin({
  root,
  ...(serverUrl ? { serverUrl } : {}),
  onBuild(res) {
    if (res.ok) {
      console.log(`[plugin:dev] rebuilt ${res.files.join(', ')}`);
    } else {
      console.error(`[plugin:dev] error: ${res.error ?? 'build failed'}`);
    }
  },
});

process.on('SIGINT', () => {
  void handle.close().then(
    () => process.exit(0),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
});
