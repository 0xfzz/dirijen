import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@dirijen/web-sdk/dev';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const result = await buildPlugin({ root });
if (!result.ok) {
  console.error(result.error ?? 'Failed to build pickaxe-hammer');
  process.exit(1);
}

const assetSrc = join(root, 'assets', 'enchanted-diamond-pickaxe.gif');
const distDir = join(root, 'dist');
if (existsSync(assetSrc)) {
  mkdirSync(distDir, { recursive: true });
  copyFileSync(assetSrc, join(distDir, 'enchanted-diamond-pickaxe.gif'));
  result.files.push('enchanted-diamond-pickaxe.gif');
}

console.log('built pickaxe-hammer:', result.files.join(', '));
