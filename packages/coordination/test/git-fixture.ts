/**
 * Temporary git repositories and coordination services for workspace tests.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type CoordService,
  type CoordServiceOptions,
  coordDbPath,
  createCoordService,
  type ParticipantId,
  type WorkspaceLease,
} from '../src/index.ts';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content, 'utf8');
}

export function writeScript(root: string, path: string, body: string): string {
  write(root, path, `#!/bin/sh\n${body}\n`);
  chmodSync(join(root, path), 0o755);
  return join(root, path);
}

export interface Fixture {
  readonly dir: string;
  readonly repo: string;
  readonly service: CoordService;
  lease(slug: string, extra?: Record<string, unknown>): Promise<WorkspaceLease>;
  close(): Promise<void>;
}

function createFixture(options: Partial<CoordServiceOptions> = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'coord-fixture-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', '.git/hooks');
  write(repo, 'README.md', '# Repo\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir, ...options });
  return {
    dir,
    repo,
    service,
    lease: (slug, extra = {}) =>
      service.workspace.create({
        rootCwd: repo,
        participantId: `p_${slug}` as ParticipantId,
        rootId: 'p_root' as ParticipantId,
        slug,
        ...extra,
      }),
    async close() {
      await service.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function withFixture(
  options: Partial<CoordServiceOptions>,
  body: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const fixture = createFixture(options);
  try {
    await body(fixture);
  } finally {
    await fixture.close();
  }
}
