/**
 * Says whether this machine can run every development command, and how to fix
 * what cannot.
 *
 * Usage:
 *   bun run doctor
 *   bun scripts/doctor.ts --self-test
 *
 * Exits 1 when something a command needs is missing. Optional items only warn.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChromiumBinary } from '../packages/web/test/e2e-browser.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export interface MachineFacts {
  readonly bun: { readonly have: string; readonly want: string };
  readonly node: { readonly have: string | null; readonly want: string };
  readonly dependenciesInstalled: boolean;
  readonly hooksPath: string;
  readonly chromium: boolean;
  readonly envFile: boolean;
}

export interface Finding {
  readonly name: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  readonly fix?: string;
}

/** Compares dotted versions; missing parts count as zero. */
export function atLeast(have: string, want: string): boolean {
  const parts = (version: string): number[] => version.trim().replace(/^v/, '').split('.').map(Number);
  const a = parts(have);
  const b = parts(want);
  for (let i = 0; i < b.length; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

const finding = (name: string, ok: boolean, detail: string, fix: string, bad: 'warn' | 'fail'): Finding =>
  ok ? { name, status: 'ok', detail } : { name, status: bad, detail, fix };

export function diagnose(facts: MachineFacts): Finding[] {
  const { bun, node } = facts;
  return [
    finding(
      'Bun',
      atLeast(bun.have, bun.want),
      `${bun.have} (needs ${bun.want} or newer)`,
      `install Bun ${bun.want} or newer from https://bun.sh`,
      'fail',
    ),
    finding(
      'Node',
      node.have !== null && atLeast(node.have, node.want),
      `${node.have ?? 'not found'} (formal models need ${node.want})`,
      `install Node ${node.want} and put it first on PATH, for example \`nvm use ${node.want}\`; fnm, mise and n read .node-version`,
      'fail',
    ),
    finding(
      'Dependencies',
      facts.dependenciesInstalled,
      facts.dependenciesInstalled ? 'installed' : 'not installed',
      'run `bun install`',
      'fail',
    ),
    finding(
      'Git hooks',
      facts.hooksPath === '.githooks',
      facts.hooksPath === '.githooks' ? 'enabled' : 'not enabled, so nothing is checked before a push',
      'run `git config core.hooksPath .githooks`',
      'fail',
    ),
    finding(
      'Chromium',
      facts.chromium,
      facts.chromium ? 'found' : 'not found, so browser tests are skipped',
      'install Chromium or Chrome, or set CHROME_PATH',
      'warn',
    ),
    finding(
      '.env',
      facts.envFile,
      facts.envFile ? 'present' : 'absent (`bun run dev` does not need it)',
      'copy .env.example to .env before using `bun run start`',
      'warn',
    ),
  ];
}

const output = (command: string, args: readonly string[]): string | null => {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
};

const pin = (file: string): string => readFileSync(join(ROOT, file), 'utf8').trim();

function readFacts(): MachineFacts {
  return {
    bun: { have: Bun.version, want: pin('.bun-version') },
    node: { have: output('node', ['--version']), want: pin('.node-version') },
    dependenciesInstalled: existsSync(join(ROOT, 'node_modules', '.bin')),
    hooksPath: output('git', ['config', 'core.hooksPath']) ?? '',
    chromium: findChromiumBinary() !== null,
    envFile: existsSync(join(ROOT, '.env')),
  };
}

function selfTest(): void {
  const good: MachineFacts = {
    bun: { have: '1.5.0', want: '1.5.0' },
    node: { have: 'v26.1.0', want: '26' },
    dependenciesInstalled: true,
    hooksPath: '.githooks',
    chromium: true,
    envFile: true,
  };
  const statuses = (facts: MachineFacts): string =>
    diagnose(facts)
      .filter((item) => item.status !== 'ok')
      .map((item) => `${item.name}:${item.status}`)
      .join();
  const cases: ReadonlyArray<readonly [MachineFacts, string]> = [
    [good, ''],
    [{ ...good, bun: { have: '1.4.9', want: '1.5.0' } }, 'Bun:fail'],
    [{ ...good, node: { have: 'v22.23.2', want: '26' } }, 'Node:fail'],
    [{ ...good, node: { have: null, want: '26' } }, 'Node:fail'],
    [{ ...good, hooksPath: '', chromium: false }, 'Git hooks:fail,Chromium:warn'],
    [{ ...good, envFile: false }, '.env:warn'],
  ];
  for (const [facts, expected] of cases) {
    const actual = statuses(facts);
    if (actual !== expected)
      throw new Error(`doctor self-test failed: expected "${expected}", got "${actual}"`);
  }
  console.log('Doctor self-test OK.');
}

if (import.meta.main) {
  if (process.argv.includes('--self-test')) {
    selfTest();
  } else {
    const findings = diagnose(readFacts());
    const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
    for (const { name, status, detail, fix } of findings) {
      console.log(`${mark[status]}  ${name.padEnd(13)} ${detail}`);
      if (fix !== undefined) console.log(`      ${''.padEnd(13)} fix: ${fix}`);
    }
    if (findings.some((item) => item.status === 'fail')) process.exit(1);
  }
}
