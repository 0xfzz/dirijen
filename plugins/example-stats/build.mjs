import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@dirijen/web-sdk/dev';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const result = await buildPlugin({ root });
if (!result.ok) {
  console.error(result.error ?? 'Failed to build example-stats');
  process.exit(1);
}
console.log('built example-stats:', result.files.join(', '));
