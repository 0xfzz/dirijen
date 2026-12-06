import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = resolve(HERE, '..', 'template');
const name = process.argv.slice(2).join(' ').trim() || 'my-plugin';
const id =
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-plugin';
const displayName = name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const target = resolve(process.cwd(), 'plugins', id);

async function renderTemplateFile(source, destination) {
  const raw = await readFile(source, 'utf8');
  const rendered = raw
    .replaceAll('{{name}}', name)
    .replaceAll('{{id}}', id)
    .replaceAll('{{displayName}}', displayName);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, rendered);
}

async function walk(dir, base = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full, base)));
    else files.push({ full, rel: full.slice(base.length + 1) });
  }
  return files;
}

const files = await walk(TEMPLATE);
for (const file of files) {
  await renderTemplateFile(file.full, join(target, file.rel.replace(/\.tmpl$/, '')));
}
console.log(`created plugin at ${target}`);
