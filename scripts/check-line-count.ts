/**
 * File-size guard: keeps production source files from growing past the 700-line
 * ceiling. Pre-existing oversized files are explicitly allowlisted for gradual
 * decomposition; any new growth or file fails `bun run check`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 700;
const ALLOWLIST = new Set<string>([
  'packages/coordination/src/types.ts',
  'packages/protocol/src/contract/api.ts',
  'packages/web-sdk/src/client/plugins/context.ts',
  'packages/web-sdk/src/contracts/api.ts',
  'packages/web/server.ts',
  'packages/web/src/client/attention/card-shell.tsx',
  'packages/web/src/client/attention/form-card.tsx',
  'packages/web/src/client/composer/composer-toolbar.tsx',
  'packages/web/src/client/composer/mention-palette.tsx',
  'packages/web/src/client/composer/prompt-editor.tsx',
  'packages/web/src/client/coordination/lifecycle/crew-world.tsx',
  'packages/web/src/client/coordination/participant-detail.tsx',
  'packages/web/src/client/gallery/gallery-components.tsx',
  'packages/web/src/client/gallery/gallery-fixtures.ts',
  'packages/web/src/client/gallery/gallery-primitives.tsx',
  'packages/web/src/client/lib/offline-cache.ts',
  'packages/web/src/client/thread/onboarding-state.tsx',
  'packages/web/src/server/client-state.ts',
  'packages/web/src/server/git/git-panel.ts',
  'packages/web/src/server/plugins/manager.ts',
  'packages/web/src/server/routes/coordination.ts',
  'packages/web/src/server/routes/events.ts',
  'plugins/aquarium/src/canvas-renderer.ts',
  'plugins/aquarium/src/simulation.ts',
  'plugins/virtual-browser/src/browser-session.ts',
  'plugins/virtual-browser/src/browser-view.tsx',
]);

const SKIP = new Set(['node_modules', 'dist', 'test', 'tests', 'bench', 'scripts', 'docs', 'examples', '.state']);

async function walk(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) await walk(path, out);
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && path.includes(`${join('src')}`)) {
      out.push(path);
    }
  }
}

const files: string[] = [];
for (const root of ['packages', 'plugins']) await walk(join(ROOT, root), files);
files.push(join(ROOT, 'packages', 'web', 'server.ts'));

const findings: string[] = [];
const stale: string[] = [];
const checked = new Set<string>();
for (const file of files) {
  const rel = relative(ROOT, file);
  checked.add(rel);
  const count = (await readFile(file, 'utf8')).split('\n').length;
  if (count > LIMIT && !ALLOWLIST.has(rel)) findings.push(`${rel}: ${count} lines (limit ${LIMIT})`);
  if (count <= LIMIT && ALLOWLIST.has(rel)) stale.push(`${rel}: ${count} lines (no longer exceeds ${LIMIT})`);
}
for (const rel of ALLOWLIST) {
  if (!checked.has(rel)) stale.push(`${rel}: missing from scanned sources`);
}
if (findings.length > 0 || stale.length > 0) {
  if (findings.length > 0) {
    console.error('File-size guard violations:\n');
    for (const finding of findings.sort()) console.error(`  - ${finding}`);
  }
  if (stale.length > 0) {
    console.error('Stale file-size allowlist entries (remove them):\n');
    for (const entry of stale.sort()) console.error(`  - ${entry}`);
  }
  process.exit(1);
}
console.log(`File-size guard OK: ${files.length} source files checked (limit ${LIMIT}, ${ALLOWLIST.size} existing allowlisted).`);
