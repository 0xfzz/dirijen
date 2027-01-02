import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  decideLegacyMcpCleanup,
  decideLegacySkillCleanup,
  isAllowedLegacySkillDigest,
  isLegacyBuiltinSkillName,
  LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256,
  LEGACY_BUILTIN_SKILL_NAMES,
  legacySkillAllowlist,
  runLegacyBuiltinCleanup,
} from '../src/server/legacy-builtin-cleanup.ts';
import { fcParams } from './setup-fc.ts';

const AGENT_DIGEST = LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-agent'][0] ?? '';

test('decideLegacySkillCleanup removes only safe allowlisted legacy copies and is idempotent', async () => {
  const allowlist = legacySkillAllowlist();
  const nameArb = fc.constantFrom(...LEGACY_BUILTIN_SKILL_NAMES, 'user-skill', '', 'dirijen-other');
  const digestArb = fc.constantFrom<'allowed' | 'unknown' | 'none'>('allowed', 'unknown', 'none');
  await fc.assert(
    fc.property(
      nameArb,
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      digestArb,
      (
        name,
        present,
        rootInsideGlobal,
        inWorkspace,
        rootSymlink,
        dirSymlink,
        fileSymlink,
        escapesRoot,
        fileRegular,
        digestKind,
      ) => {
        const digest =
          digestKind === 'allowed'
            ? (allowlist['dirijen-agent'][0] ?? AGENT_DIGEST)
            : digestKind === 'unknown'
              ? 'f'.repeat(64)
              : null;
        const facts = {
          name,
          present,
          rootInsideGlobal,
          inWorkspace,
          rootSymlink,
          dirSymlink,
          fileSymlink,
          escapesRoot,
          fileRegular,
          digest,
          allowlist,
        };
        const decision = decideLegacySkillCleanup(facts);
        const safe =
          isLegacyBuiltinSkillName(name) &&
          present &&
          rootInsideGlobal &&
          !inWorkspace &&
          !rootSymlink &&
          !dirSymlink &&
          !fileSymlink &&
          !escapesRoot &&
          fileRegular &&
          digest !== null &&
          isAllowedLegacySkillDigest(name, digest, allowlist);
        assert.equal(decision === 'remove', safe);
        if (isLegacyBuiltinSkillName(name) && present) {
          assert.notEqual(decision, 'absent');
        }
        if (decision === 'remove') {
          const retry = decideLegacySkillCleanup({ ...facts, present: false });
          assert.equal(retry, 'absent');
        }
        if (
          digestKind === 'unknown' &&
          isLegacyBuiltinSkillName(name) &&
          present &&
          rootInsideGlobal &&
          !inWorkspace &&
          !rootSymlink &&
          !dirSymlink &&
          !fileSymlink &&
          !escapesRoot &&
          fileRegular
        ) {
          assert.equal(decision, 'skip-modified');
        }
      },
    ),
    { ...fcParams, numRuns: 200 },
  );
});

test('decideLegacyMcpCleanup only removes verified global legacy entries with a safe remover', async () => {
  const serverArb = fc.constantFrom('dirijen-recall', 'other-server');
  const scopeArb = fc.constantFrom<'user' | 'project' | 'local' | undefined>(
    'user',
    'project',
    'local',
    undefined,
  );
  const sourceArb = fc.constantFrom<'config' | 'runtime' | 'session' | undefined>(
    'config',
    'runtime',
    'session',
    undefined,
  );
  const targetArb = fc.constantFrom<string | undefined>('dirijen recall', 'node server.js', undefined);
  const upToDateArb = fc.constantFrom<boolean | undefined>(true, false, undefined);
  await fc.assert(
    fc.property(
      serverArb,
      fc.boolean(),
      fc.boolean(),
      upToDateArb,
      sourceArb,
      scopeArb,
      targetArb,
      fc.boolean(),
      (serverName, installed, supported, upToDate, source, scope, target, canRemove) => {
        const decision = decideLegacyMcpCleanup({
          serverName,
          installed,
          supported,
          ...(upToDate !== undefined ? { upToDate } : {}),
          ...(source !== undefined ? { source } : {}),
          ...(scope !== undefined ? { scope } : {}),
          ...(target !== undefined ? { target } : {}),
          canRemove,
        });
        if (!installed || !supported || serverName !== 'dirijen-recall') {
          assert.equal(decision, 'absent');
        }
        const safe =
          serverName === 'dirijen-recall' &&
          installed &&
          supported &&
          upToDate === true &&
          (source === undefined || source === 'config') &&
          scope !== 'project' &&
          scope !== 'local' &&
          (target === undefined || target === 'dirijen recall' || target === 'dirijen') &&
          canRemove;
        assert.equal(decision === 'remove', safe);
        if (
          (source !== undefined && source !== 'config') ||
          scope === 'project' ||
          scope === 'local' ||
          upToDate === false ||
          (target !== undefined && target !== 'dirijen recall' && target !== 'dirijen') ||
          (installed && supported && serverName === 'dirijen-recall' && !canRemove)
        ) {
          assert.notEqual(decision, 'remove');
        }
      },
    ),
    { ...fcParams, numRuns: 200 },
  );
});

test('filesystem cleanup preserves generated modified content and is idempotent for allowlisted content', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...LEGACY_BUILTIN_SKILL_NAMES),
      fc.string({ minLength: 1, maxLength: 80 }).filter((value) => value.trim().length > 0),
      fc.boolean(),
      async (skill, content, allowContent) => {
        const root = await mkdtemp(join(tmpdir(), 'dirijen-legacy-prop-'));
        try {
          const home = join(root, 'home');
          const workspace = join(root, 'workspace');
          const skillDir = join(home, '.agents', 'skills', skill);
          const file = join(skillDir, 'SKILL.md');
          await mkdir(skillDir, { recursive: true });
          await mkdir(workspace, { recursive: true });
          await writeFile(file, content, 'utf8');

          const options = {
            homeDir: home,
            env: {},
            cwd: workspace,
            currentSkillContent: {
              [skill]: allowContent ? content : `${content}\nuser-modified`,
            },
          };
          const first = await runLegacyBuiltinCleanup(options);
          if (allowContent) {
            assert.equal(first.removedSkills.length, 1);
            assert.equal(
              await lstat(file).then(
                () => true,
                () => false,
              ),
              false,
            );
            const retry = await runLegacyBuiltinCleanup(options);
            assert.equal(retry.changed, false);
            assert.equal(retry.removedSkills.length, 0);
            assert.equal(retry.skippedSkills.length, 0);
          } else {
            assert.equal(first.removedSkills.length, 0);
            assert.equal(await readFile(file, 'utf8'), content);
            assert.ok(
              first.skippedSkills.some(
                (entry) => entry.skill === skill && entry.decision === 'skip-modified',
              ),
            );
            const retry = await runLegacyBuiltinCleanup(options);
            assert.equal(retry.removedSkills.length, 0);
            assert.equal(await readFile(file, 'utf8'), content);
          }
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
    ),
    { ...fcParams, numRuns: 20 },
  );
});

test('filesystem cleanup rejects generated symlink and path-escape hazards while preserving targets', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom('root-symlink', 'dir-symlink', 'file-symlink', 'escape-location'),
      fc.constantFrom(...LEGACY_BUILTIN_SKILL_NAMES),
      async (hazard, skill) => {
        const root = await mkdtemp(join(tmpdir(), 'dirijen-legacy-hazard-'));
        try {
          const home = join(root, 'home');
          const workspace = join(root, 'workspace');
          const outside = join(root, 'outside');
          await mkdir(join(home, '.agents', 'skills'), { recursive: true });
          await mkdir(workspace, { recursive: true });
          await mkdir(outside, { recursive: true });
          const targetFile = join(outside, 'SKILL.md');
          await writeFile(targetFile, 'protected target\n', 'utf8');
          const canonicalRoot =
            hazard === 'root-symlink' ? join(home, '.alt-root') : join(home, '.agents', 'skills');
          if (hazard === 'root-symlink') await symlink(outside, canonicalRoot);
          const skillDir = join(canonicalRoot, skill);
          if (hazard === 'dir-symlink') await symlink(outside, skillDir);
          if (hazard === 'file-symlink') {
            await mkdir(skillDir, { recursive: true });
            await symlink(targetFile, join(skillDir, 'SKILL.md'));
          }

          const result = await runLegacyBuiltinCleanup({
            homeDir: home,
            env: {},
            cwd: workspace,
            ...(hazard === 'root-symlink' ? { globalSkillDirs: [canonicalRoot] } : {}),
            ...(hazard === 'escape-location'
              ? {
                  adapters: {
                    async list() {
                      return [{ id: 'escape-adapter' }];
                    },
                    async inspectIntegrations(
                      _id: string,
                      opts: {
                        readonly targets: readonly {
                          readonly id: string;
                          readonly kind: 'skill' | 'mcp';
                          readonly name: string;
                        }[];
                        readonly cwd?: string;
                      },
                    ) {
                      return opts.targets.map((target) =>
                        target.kind === 'skill' && target.id === `legacy-${skill}-skill`
                          ? {
                              id: target.id,
                              kind: 'skill' as const,
                              installed: true,
                              supported: true,
                              location: `${home}/.adapter/../../workspace/${skill}/SKILL.md`,
                            }
                          : {
                              id: target.id,
                              kind: target.kind,
                              installed: false,
                              supported: false,
                            },
                      );
                    },
                  },
                }
              : {}),
          });
          assert.equal(result.removedSkills.length, 0);
          assert.equal(await readFile(targetFile, 'utf8'), 'protected target\n');
          assert.ok(result.skippedSkills.length > 0);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
    ),
    { ...fcParams, numRuns: 20 },
  );
});
