import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const PACKAGES_ROOT = new URL('../../', import.meta.url).pathname;

async function adapterSourceFiles(): Promise<string[]> {
  const packages = await readdir(PACKAGES_ROOT, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of packages) {
    if (!entry.isDirectory() || !entry.name.startsWith('adapter-')) continue;
    const src = join(PACKAGES_ROOT, entry.name, 'src');
    const entries = await readdir(src, { withFileTypes: true });
    for (const file of entries) {
      if (file.isFile() && file.name.endsWith('.ts')) files.push(join(src, file.name));
    }
  }
  return files;
}

test('adapter source routes I/O through AdapterCtx ports (no direct OS/process/global fetch)', async () => {
  const files = await adapterSourceFiles();
  assert.ok(files.length > 0);
  const forbiddenImports = [
    /from\s+['"]@dirijen\/platform\/fs['"]/,
    /from\s+['"]node:(?:fs|child_process|os|net)(?:\/[^'"]*)?['"]/,
    /from\s+['"](?:fs|fs\/promises|child_process|os|net)['"]/,
    /import\s*\(\s*['"]@dirijen\/platform\/fs['"]\s*\)/,
    /import\s*\{[^}]*\bisProcessAlive\b[^}]*\}\s*from\s*['"]@dirijen\/platform['"]/,
  ];
  const forbiddenCalls = [
    /\bprocess\.env\b/,
    /\bprocess\.cwd\b/,
    /\bDate\.now\s*\(/,
    /\btmpdir\s*\(/,
    /\bhomedir\s*\(/,
    /(?<![\w$.])fetch\(/,
  ];
  // Harness-loaded extension modules register MCP servers directly with the
  // harness process; they are not AdapterCtx-driven adapter I/O.
  const harnessLoadedExtensions = new Set(['pi-session-mcp-extension.ts']);
  const violations: string[] = [];
  for (const file of files) {
    if (harnessLoadedExtensions.has(file.split('/').pop() ?? '')) continue;
    const source = await readFile(file, 'utf8');
    for (const pattern of forbiddenImports) {
      if (pattern.test(source)) violations.push(`${file}: ${pattern}`);
    }
    for (const pattern of forbiddenCalls) {
      if (pattern.test(source)) violations.push(`${file}: ${pattern}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('adapter-example source keeps external imports on the public protocol adapter entrypoint', async () => {
  const src = join(PACKAGES_ROOT, 'adapter-example', 'src');
  const entries = await readdir(src, { withFileTypes: true });
  const external: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const source = await readFile(join(src, entry.name), 'utf8');
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const specifier = match[1] ?? '';
      if (!specifier.startsWith('.')) external.push(`${entry.name}: ${specifier}`);
    }
  }
  assert.ok(external.length > 0);
  assert.deepEqual(
    external.filter((entry) => !entry.endsWith(': @dirijen/protocol/adapter')),
    [],
  );
});
