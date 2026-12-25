/**
 * Zero-dependency Conventional Commit validator.
 *
 * Format:
 *   <type>(<scope>)[!]: <subject>
 *
 * Allowed scopes are derived dynamically from workspace directories under
 * `packages/*` and `plugins/*`, plus curated cross-cutting scopes.
 *
 * Usage:
 *   bun scripts/check-commit-msg.ts --file <path>
 *   bun scripts/check-commit-msg.ts --range <base..head>
 *   bun scripts/check-commit-msg.ts --self-test
 */

import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED_TYPES = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'docs',
  'test',
  'chore',
  'ci',
  'build',
  'style',
  'revert',
] as const;

export const CROSS_CUTTING_SCOPES = [
  'repo',
  'ci',
  'deps',
  'docs',
  'formal',
  'skills',
  'plugins',
  'adapters',
  'release',
] as const;

const MAX_SUBJECT_LENGTH = 100;
const HEADER_RE = /^([a-z]+)\(([a-z0-9][a-z0-9-]*)\)(!)?:\s(.+)$/;

export function collectAllowedScopes(root: string = ROOT): Set<string> {
  const scopes = new Set<string>(CROSS_CUTTING_SCOPES);
  for (const parent of ['packages', 'plugins']) {
    try {
      for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
        if (entry.isDirectory()) scopes.add(entry.name);
      }
    } catch {
      // Ignore missing top-level directory in isolated test fixtures.
    }
  }
  return scopes;
}

export function validateCommitMessage(rawMessage: string, allowedScopes: ReadonlySet<string>): string | null {
  const firstLine =
    rawMessage
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('#')) ?? '';

  if (firstLine === '') {
    return 'commit message header is empty';
  }
  if (/^Merge (?:branch|pull request|remote-tracking branch)\b/.test(firstLine)) {
    return null;
  }
  if (/^Revert ".+"$/.test(firstLine)) {
    return null;
  }
  const match = HEADER_RE.exec(firstLine);
  if (match === null) {
    return `expected "<type>(<scope>): <subject>", got "${firstLine}"`;
  }
  const type = match[1] ?? '';
  const scope = match[2] ?? '';
  const subject = match[4] ?? '';

  if (!ALLOWED_TYPES.includes(type as (typeof ALLOWED_TYPES)[number])) {
    return `unknown commit type "${type}" (allowed: ${ALLOWED_TYPES.join(', ')})`;
  }
  if (!allowedScopes.has(scope)) {
    return `unknown commit scope "${scope}" (use a packages/* or plugins/* directory name, or one of: ${CROSS_CUTTING_SCOPES.join(', ')})`;
  }
  if (subject.length > MAX_SUBJECT_LENGTH) {
    return `subject exceeds ${MAX_SUBJECT_LENGTH} characters (${subject.length})`;
  }
  if (subject.endsWith('.')) {
    return 'subject must not end with a trailing period';
  }
  if (/^[A-Z][a-z]/.test(subject)) {
    return `subject should start lowercase ("${subject}")`;
  }
  return null;
}

function runSelfTest(): void {
  const scopes = new Set<string>([...CROSS_CUTTING_SCOPES, 'runtime', 'web', 'adapter-pi']);
  const assert = (cond: unknown, msg: string): void => {
    if (!cond) throw new Error(`commit-msg self-test failed: ${msg}`);
  };
  assert(validateCommitMessage('feat(web): add theme toggle', scopes) === null, 'valid feat passes');
  assert(
    validateCommitMessage('fix(adapter-pi)!: drop legacy flag\n\nBREAKING CHANGE: flag removed', scopes) ===
      null,
    'valid breaking fix passes',
  );
  assert(validateCommitMessage('chore(deps): bump knip', scopes) === null, 'cross-cutting scope passes');
  assert(
    validateCommitMessage('Merge pull request #12 from org/branch', scopes) === null,
    'merge commit passes',
  );
  assert(validateCommitMessage('Revert "feat(web): something"', scopes) === null, 'revert commit passes');
  assert(validateCommitMessage('feat(web): add HTTP parser', scopes) === null, 'acronym start passes');
  assert(validateCommitMessage('update stuff', scopes) !== null, 'untyped commit fails');
  assert(validateCommitMessage('wip(web): quick save', scopes) !== null, 'bad type fails');
  assert(validateCommitMessage('fix(unknown-pkg): boom', scopes) !== null, 'bad scope fails');
  assert(validateCommitMessage('fix(web): Trailing period.', scopes) !== null, 'trailing period fails');
  assert(validateCommitMessage('fix(web): Capitalized start', scopes) !== null, 'capitalized subject fails');
  assert(validateCommitMessage(`fix(web): ${'a'.repeat(101)}`, scopes) !== null, 'overlong subject fails');
  console.log('Commit-msg self-test OK: valid headers, scopes, merges, and invalid formats are checked.');
}

async function checkRange(range: string, allowedScopes: ReadonlySet<string>): Promise<void> {
  const proc = Bun.spawn(['git', 'log', '--format=%H%x00%s%x1e', range], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`git log failed for range "${range}": ${stderr.trim()}`);
  }
  const errors: string[] = [];
  for (const record of stdout.split('\x1e')) {
    const trimmed = record.trim();
    if (trimmed === '') continue;
    const sep = trimmed.indexOf('\x00');
    if (sep === -1) continue;
    const sha = trimmed.slice(0, sep).slice(0, 7);
    const subject = trimmed.slice(sep + 1);
    const err = validateCommitMessage(subject, allowedScopes);
    if (err !== null) errors.push(`${sha}: ${err}`);
  }
  if (errors.length > 0) {
    console.error(`Conventional Commit violations in ${range}:\n`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`Commit messages OK for range ${range}.`);
}

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx === -1 ? undefined : process.argv[idx + 1];
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const allowedScopes = collectAllowedScopes();
  const file = argValue('--file');
  if (file !== undefined) {
    const content = await readFile(file, 'utf8');
    const err = validateCommitMessage(content, allowedScopes);
    if (err !== null) {
      console.error(`Invalid commit message: ${err}`);
      process.exit(1);
    }
    return;
  }
  const range = argValue('--range');
  if (range !== undefined) {
    await checkRange(range, allowedScopes);
    return;
  }
  throw new Error('usage: bun scripts/check-commit-msg.ts (--self-test | --file <path> | --range <a..b>)');
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
