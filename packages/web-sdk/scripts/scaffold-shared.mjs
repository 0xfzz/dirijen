import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Parse `name words --dir <path>` (also accepts `--dir=<path>`). */
export function parseScaffoldArgs(argv) {
  let dir;
  const nameParts = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dir') {
      const next = argv[index + 1];
      if (next === undefined) throw new Error('--dir requires a path');
      dir = next;
      index += 1;
      continue;
    }
    if (arg.startsWith('--dir=')) {
      dir = arg.slice('--dir='.length);
      if (dir === '') throw new Error('--dir requires a path');
      continue;
    }
    nameParts.push(arg);
  }
  return { name: nameParts.join(' ').trim(), dir };
}

export function slugifyId(rawName, fallback) {
  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? fallback : slug;
}

export function displayNameFor(rawName, fallback) {
  const source = rawName.trim() === '' ? fallback : rawName;
  return source.replace(/[-_]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Write a scaffold file atomically only when absent; returns true when it was created. */
export async function writeFileIfAbsent(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, contents, { flag: 'wx' });
    return true;
  } catch (error) {
    // EEXIST includes files, directories, and symlinks (including dangling
    // ones). They all already own the target name; I/O/permission errors from
    // actual creation must remain visible rather than looking like absence.
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

export function renderTemplate(text, values) {
  let rendered = text;
  for (const [key, value] of Object.entries(values)) {
    rendered = rendered.replaceAll(`{{${key}}}`, value);
  }
  return rendered;
}
