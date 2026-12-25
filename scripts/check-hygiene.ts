/**
 * Non-source privacy & secret hygiene guard (complements `check-hardcoded.ts`).
 *
 * Scans tracked files from `git ls-files`:
 *   - Non-source files (docs, tests, configs, JSON/YAML/TOML, scripts) for
 *     hardcoded OS home paths outside the neutral placeholder allowlist.
 *   - All tracked files (excluding synthetic fixture patterns) for raw private
 *     key headers or common committed token prefixes.
 *
 * Usage:
 *   bun scripts/check-hygiene.ts
 *   bun scripts/check-hygiene.ts --self-test
 */

import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED_HOME_NAMES = new Set([
  'user',
  'u',
  'example',
  'Shared',
  'runner',
  'ubuntu',
  'dev',
  'alice',
  'bob',
  'test',
  'tester',
  'someone',
  'me',
  'me-work',
  'name',
  'yourname',
  'username',
  'home',
  'foo',
  'bar',
  'a',
  'up',
  'win',
  'codex',
  'fake',
  'fallback',
  'explicit',
  'secret',
  'config',
  'env',
  'cwd',
  'TTY',
  'FS',
  'agent',
  'demo',
  'work',
  'app',
  'project',
  'repo',
  'new',
  'sample-user',
]);

const SECRET_FIXTURE_PATHS = new Set([
  'packages/runtime/formal/redact.tla.ts',
  'packages/runtime/test/redact.property.test.ts',
  'packages/runtime/test/redaction-registry.test.ts',
]);

function currentOsUsername(): string | null {
  try {
    const name = userInfo().username.trim();
    return name === '' || ALLOWED_HOME_NAMES.has(name) ? null : name;
  } catch {
    return null;
  }
}

const HOME_PATH_RE = /(?:\/home|\/Users)\/([A-Za-z0-9._-]+)|C:\\Users\\([A-Za-z0-9._-]+)/g;

const SECRET_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: 'private-key-header', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{24,}\b/ },
];

const TEXT_EXT_RE = /\.(?:md|mdx|txt|json|jsonc|yaml|yml|toml|ts|tsx|js|jsx|mjs|cjs|sh|css|html|svg)$/i;

export interface HygieneFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly detail: string;
}

function isProdSource(relPath: string): boolean {
  return /^(?:packages|plugins)\/[^/]+\/src\//.test(relPath);
}

function isBinaryOrSkipped(relPath: string): boolean {
  if (relPath === 'bun.lock' || relPath === 'package-lock.json') return true;
  if (relPath.startsWith('scripts/check-hygiene.ts')) return true;
  if (!TEXT_EXT_RE.test(relPath) && !relPath.startsWith('.githooks/') && !relPath.endsWith('.env.example')) {
    return true;
  }
  return false;
}

function scanHomePathsInLine(
  relPath: string,
  line: string,
  lineNo: number,
  localUsername: string | null,
): HygieneFinding[] {
  const findings: HygieneFinding[] = [];
  HOME_PATH_RE.lastIndex = 0;
  for (let m = HOME_PATH_RE.exec(line); m !== null; m = HOME_PATH_RE.exec(line)) {
    const name = m[1] ?? m[2] ?? '';
    if (name === '' || name.startsWith('.') || name.startsWith('<') || name.startsWith('$')) {
      continue;
    }
    if (localUsername !== null && name === localUsername) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: 'local-home-path',
        detail: 'contains local OS username in home path (use /home/user/... or /workspace)',
      });
      continue;
    }
    if (ALLOWED_HOME_NAMES.has(name)) continue;
    findings.push({
      file: relPath,
      line: lineNo,
      rule: 'home-path',
      detail: `non-placeholder home path "${m[0]}" (use /home/user/... or /workspace)`,
    });
  }
  return findings;
}

export function scanHygieneText(
  relPath: string,
  content: string,
  localUsername: string | null = null,
): HygieneFinding[] {
  const findings: HygieneFinding[] = [];
  const checkHome = !isProdSource(relPath);
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;

    if (checkHome) {
      findings.push(...scanHomePathsInLine(relPath, line, lineNo, localUsername));
    }

    if (!SECRET_FIXTURE_PATHS.has(relPath)) {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.re.test(line)) {
          findings.push({
            file: relPath,
            line: lineNo,
            rule: pattern.name,
            detail: `possible committed secret matching ${pattern.name}`,
          });
        }
      }
    }
  }
  return findings;
}

async function listTrackedFiles(): Promise<string[]> {
  const proc = Bun.spawn(['git', 'ls-files'], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git ls-files failed with exit ${code}`);
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !isBinaryOrSkipped(line));
}

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`hygiene self-test failed: ${message}`);
}

function runSelfTest(): void {
  assertSelfTest(
    scanHygieneText('README.md', 'See /home/user/project and /Users/example/app').length === 0,
    'placeholder home paths should pass',
  );
  assertSelfTest(
    scanHygieneText('README.md', 'See /home/realperson/secret').some((f) => f.rule === 'home-path'),
    'real home path in docs should fail',
  );
  assertSelfTest(
    scanHygieneText('packages/demo/src/a.ts', 'const p = "/home/realperson/x"').length === 0,
    'prod source home paths are left to check-hardcoded.ts',
  );
  const fakeKey = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  assertSelfTest(
    scanHygieneText('packages/demo/src/a.ts', fakeKey).some((f) => f.rule === 'private-key-header'),
    'private key header should fail everywhere',
  );
  console.log('Hygiene self-test OK: non-source home paths and secret headers are detected.');
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const files = await listTrackedFiles();
  const localUsername = currentOsUsername();
  const findings: HygieneFinding[] = [];
  for (const relPath of files) {
    let content: string;
    try {
      content = await readFile(join(ROOT, relPath), 'utf8');
    } catch {
      continue;
    }
    findings.push(...scanHygieneText(relPath, content, localUsername));
  }

  if (findings.length > 0) {
    console.error('Hygiene violations:\n');
    for (const f of findings.slice(0, 50)) {
      console.error(`  - ${f.file}:${f.line} [${f.rule}] ${f.detail}`);
    }
    if (findings.length > 50) {
      console.error(`  ... and ${findings.length - 50} more`);
    }
    process.exit(1);
  }
  console.log(
    `Hygiene OK: ${files.length} tracked file(s) scanned; 0 home-path or secret-header violations.`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
