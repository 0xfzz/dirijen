import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@dirijen/web-sdk/dev';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const result = await buildPlugin({ root });
if (!result.ok) {
  console.error(result.error ?? 'Failed to build pickaxe-hammer');
  process.exit(1);
}

// The sprite is inline SVG in the client bundle, so there is no binary asset to copy.
console.log('built pickaxe-hammer:', result.files.join(', '));
