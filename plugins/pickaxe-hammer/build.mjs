import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@dirijen/web-sdk/dev';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const result = await buildPlugin({ root });
if (!result.ok) {
  console.error(result.error ?? 'Failed to build pickaxe-hammer');
  process.exit(1);
}

// The optimized 16x16 animated GIF is inlined as a data URI into client.js for zero-request rendering.
console.log('built pickaxe-hammer:', result.files.join(', '));
