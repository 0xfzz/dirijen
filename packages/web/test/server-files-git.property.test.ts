import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, open, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createAttachmentStore, MAX_ATTACHMENT_BYTES } from '../src/server/files/attachments.ts';
import { listDirectory, openFileDownload, searchPaths } from '../src/server/files/files.ts';
import { resolveWithinRoot, sanitizeRelPath } from '../src/server/files/files-policy.ts';
import { openSafeRegularFile } from '../src/server/files/fs-safety.ts';
import {
  createDirectory,
  listDirectoryFolders,
  listWorkspaceFiles,
} from '../src/server/files/workspace-fs.ts';
import {
  clearGitPanelCache,
  parseNameStatusZ,
  parseNumstatZ,
  parsePorcelainV2,
  readGitBlob,
  readGitContext,
  readGitHistory,
  readGitPatches,
  readGitStatus,
} from '../src/server/git/git-panel.ts';
import { createCliGitRunner, type GitRunner } from '../src/server/git/git-runner.ts';
import {
  createGitWorktree,
  removeGitWorktree,
  resolveWorkspaceSubworkspaces,
} from '../src/server/git/git-worktree.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { fcParams } from './setup-fc.ts';

test('server/files/*: attachments, policy, fs-safety, files, and workspace-fs cover all branches', async () => {
  // Property checks on sanitizeRelPath & resolveWithinRoot
  fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (raw) => {
      const res = sanitizeRelPath(raw);
      if (
        raw.includes('\0') ||
        raw.includes('%') ||
        raw.startsWith('/') ||
        raw.startsWith('\\') ||
        /^[A-Za-z]:/.test(raw)
      ) {
        assert.equal(res.ok, false);
      }
      if (res.ok) {
        const joined = resolveWithinRoot('/workspace/root', res.rel);
        assert.ok(joined === null || joined === '/workspace/root' || joined.startsWith('/workspace/root/'));
      }
    }),
    fcParams,
  );
  assert.equal(sanitizeRelPath('C:\\win\\file').ok, false);
  assert.equal(resolveWithinRoot('/workspace/root', '../escape'), null);

  const dir = await mkdtemp(join(tmpdir(), 'web-files-edge-'));
  try {
    // Legacy attachments/index.json import + rollback + URI/error paths + store.dispose closing internal webDb
    const legState = join(dir, 'att-leg');
    await mkdir(join(legState, 'attachments'), { recursive: true });
    await writeFile(
      join(legState, 'attachments', 'index.json'),
      JSON.stringify([
        {
          id: 'att_11111111',
          name: 'f.txt',
          mediaType: 'text/plain',
          size: 1,
          filePath: join(legState, 'attachments', 'att_11111111.txt'),
          createdAt: 1,
        },
        {
          id: 'att_22222222-2222-4222-8222-222222222222',
          name: 'esc.txt',
          mediaType: 'text/plain',
          size: 1,
          filePath: join(dir, 'outside-att.txt'),
          createdAt: 1,
        },
      ]),
    );
    const storeLeg = await createAttachmentStore(legState);
    // Stage empty, oversized, and custom cwd attachments (lines 172-187, 196)
    await assert.rejects(() => storeLeg.stage({ data: new Uint8Array(0) }), /empty/);
    await assert.rejects(
      () => storeLeg.stage({ data: { length: MAX_ATTACHMENT_BYTES + 1 } as never }),
      /exceeds/,
    );
    const cwdStaged = await storeLeg.stage({
      data: new TextEncoder().encode('hi'),
      name: 'a.txt',
      cwd: join(dir, 'cwd-att'),
    });
    assert.ok((await storeLeg.read(cwdStaged.id)).bytes.byteLength === 2);
    // Missing file on disk, escaping stored path (line 178), + malformed vs valid-format unknown ID (line 264)
    await assert.rejects(() => storeLeg.read('../bad'), /no attachment/);
    await assert.rejects(() => storeLeg.read('att_11111111'), /no longer on disk/);
    await assert.rejects(
      () => storeLeg.read('att_22222222-2222-4222-8222-222222222222'),
      /escapes storage root/,
    );
    // Save with blank display name -> sanitizeDisplayName extension fallback
    const savedBlank = await storeLeg.stage({
      name: '...',
      mediaType: 'application/pdf',
      data: new TextEncoder().encode('%PDF-1.4'),
    });
    assert.ok(savedBlank.name.endsWith('.pdf'));
    // Resolve prompt inputs across id, uri, data:, file://, bad encoding, and invalid inputs
    await assert.rejects(() => storeLeg.resolvePromptInputs([null as never]), /must be an object/);
    await assert.rejects(() => storeLeg.resolvePromptInputs([{ id: '../bad' }]), /unknown attachment/);
    await assert.rejects(
      () => storeLeg.resolvePromptInputs([{ id: 'att_00000000-0000-4000-8000-000000000000' }]),
      /unknown attachment/,
    );
    await assert.rejects(() => storeLeg.resolvePromptInputs([{}]), /requires either/);
    const resolvedUris = await storeLeg.resolvePromptInputs([
      { id: savedBlank.id },
      { uri: 'data:text/plain;base64,QQ==' },
      { uri: 'file:///workspace/pic.png', mediaType: 'image/png' },
      { uri: 'file:///%ZZ' },
    ]);
    assert.equal(resolvedUris.coreAttachments.length, 4);
    await storeLeg.dispose();

    // Rollback branch in legacy attachments import when SQL insert throws
    const badLeg = join(dir, 'att-bad');
    await mkdir(join(badLeg, 'attachments'), { recursive: true });
    await writeFile(
      join(badLeg, 'attachments', 'index.json'),
      JSON.stringify([{ id: 'att_x', name: null, mediaType: 'text/plain', size: 1, filePath: '/tmp/x' }]),
    );
    const dbBad = await openWebDatabase(badLeg);
    const recoveredLeg = await createAttachmentStore(badLeg, dbBad);
    await recoveredLeg.dispose();
    await dbBad.close();

    // fs-safety: EACCES, non-regular file (directory), handle.stat throwing catch
    const subDir = join(dir, 'fs-root');
    const outsideDir = join(dir, 'outside');
    await mkdir(join(subDir, 'nested'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const lockedFile = join(subDir, 'locked.txt');
    await writeFile(lockedFile, 'secret');
    await chmod(lockedFile, 0o000);
    if (process.getuid?.() !== 0) {
      const lockedOpen = await openSafeRegularFile(lockedFile);
      assert.equal(lockedOpen.ok === false ? lockedOpen.code : undefined, 'permission');
    }
    await chmod(lockedFile, 0o644);
    const dirOpen = await openSafeRegularFile(subDir);
    assert.equal(dirOpen.ok === false ? dirOpen.code : undefined, 'not_file');
    await assert.rejects(
      () =>
        openSafeRegularFile(lockedFile, (async () => ({
          async stat() {
            throw new Error('stat failure');
          },
          async close() {},
        })) as never),
      /stat failure/,
    );

    // files.ts: unknown_session, outside_root parent symlink, missing parent, direct symlink, EACCES subdir, ENOTDIR listDirectory
    assert.equal((await listDirectory(join(dir, 'no-such-root'), '', false)).ok, false);
    const linkDir = join(subDir, 'esc');
    await symlink(outsideDir, linkDir);
    await writeFile(join(outsideDir, 'out.txt'), 'out');
    const directSym = join(subDir, 'direct-sym.txt');
    await symlink(lockedFile, directSym);
    const lockedSub = join(subDir, 'locked-sub');
    await mkdir(lockedSub, { recursive: true });
    await chmod(lockedSub, 0o000);
    const escList = await listDirectory(subDir, 'esc/out.txt', false);
    assert.equal(escList.ok === false ? escList.code : undefined, 'outside_root');
    const missingParentList = await listDirectory(subDir, 'missing-parent/child.txt', false);
    assert.equal(missingParentList.ok === false ? missingParentList.code : undefined, 'not_found');
    const missingEntryList = await listDirectory(subDir, 'missing-entry', false);
    assert.equal(missingEntryList.ok === false ? missingEntryList.code : undefined, 'not_found');
    const directSymList = await listDirectory(subDir, 'direct-sym.txt', false);
    assert.equal(directSymList.ok === false ? directSymList.code : undefined, 'symlink');
    if (process.getuid?.() !== 0) {
      const lockedSubList = await listDirectory(subDir, 'locked-sub', false);
      assert.equal(lockedSubList.ok === false ? lockedSubList.code : undefined, 'permission');
      await searchPaths(subDir, 'locked');
    }
    await chmod(lockedSub, 0o755);
    const lockedFileList = await listDirectory(subDir, 'locked.txt', false);
    assert.equal(lockedFileList.ok === false ? lockedFileList.code : undefined, 'not_directory');

    // FIFO entry ("other" kind in listDirectory) if mkfifo succeeds on host
    try {
      execFileSync('mkfifo', [join(subDir, 'pipe.fifo')]);
      const fifoList = await listDirectory(subDir, '', false);
      assert.equal(fifoList.ok, true);
      if (fifoList.ok) assert.ok(fifoList.entries.some((e) => e.kind === 'other'));
    } catch {
      /* mkfifo unavailable */
    }

    // Empty file + suffix range + invalid range + stream cancel + sparse >200MiB file
    const emptyFile = join(subDir, 'empty.bin');
    await writeFile(emptyFile, '');
    const emptyDl = await openFileDownload({ root: subDir, path: 'empty.bin', attachment: false });
    assert.equal(emptyDl.ok, true);
    if (emptyDl.ok) {
      assert.equal((await new Response(emptyDl.download.stream).arrayBuffer()).byteLength, 0);
      await emptyDl.download.close();
    }

    const rangedFile = join(subDir, 'data.bin');
    await writeFile(rangedFile, '0123456789');
    const sufDl = await openFileDownload({
      root: subDir,
      path: 'data.bin',
      attachment: false,
      range: 'bytes=-4',
    });
    assert.equal(sufDl.ok, true);
    if (sufDl.ok) {
      assert.equal(sufDl.download.status, 206);
      await sufDl.download.stream.cancel();
    }
    // File >64KiB truncated after first chunk hits bytesRead <= 0 EOF path (files.ts:378-380)
    const shrinkFile = join(subDir, 'shrink.bin');
    await writeFile(shrinkFile, Buffer.alloc(70 * 1024, 65));
    const shrinkDl = await openFileDownload({ root: subDir, path: 'shrink.bin', attachment: false });
    if (shrinkDl.ok) {
      const rdr = shrinkDl.download.stream.getReader();
      assert.equal((await rdr.read()).done, false);
      await truncate(shrinkFile, 0);
      assert.equal((await rdr.read()).done, true);
    }
    const badRangeDl = await openFileDownload({
      root: subDir,
      path: 'data.bin',
      attachment: false,
      range: 'bytes=9-2',
    });
    assert.equal(badRangeDl.ok, true);
    if (badRangeDl.ok) {
      assert.equal(badRangeDl.download.status, 200);
      await badRangeDl.download.close();
    }
    const zeroSufDl = await openFileDownload({
      root: subDir,
      path: 'data.bin',
      attachment: false,
      range: 'bytes=-0',
    });
    if (zeroSufDl.ok) await zeroSufDl.download.close();

    // Sparse >200 MiB file hits DOWNLOAD_MAX_BYTES too_large check with zero disk allocation
    const hugeSparse = join(subDir, 'huge.bin');
    const fh = await open(hugeSparse, 'w');
    await fh.truncate(201 * 1024 * 1024);
    await fh.close();
    const hugeDl = await openFileDownload({ root: subDir, path: 'huge.bin', attachment: false });
    assert.equal(hugeDl.ok, false);
    if (!hugeDl.ok) assert.equal(hugeDl.code, 'too_large');

    // workspace-fs: invalid dirs, EACCES, createDirectory on missing/existing, extraRoots + LRU eviction (>24 roots)
    await assert.rejects(() => listDirectoryFolders(join(dir, 'nope')), /not a directory/);
    const lockedDir = join(dir, 'locked-dir');
    await mkdir(lockedDir, { recursive: true });
    await chmod(lockedDir, 0o000);
    if (process.getuid?.() !== 0) {
      await assert.rejects(() => listDirectoryFolders(lockedDir), /cannot read directory/);
    }
    await chmod(lockedDir, 0o755);
    await assert.rejects(() => createDirectory(join(dir, 'nope'), 'newdir'), /not a directory/);
    await createDirectory(subDir, 'fresh');
    await assert.rejects(() => createDirectory(subDir, 'fresh'), /already exists/);
    const roDir = join(dir, 'ro-parent');
    await mkdir(roDir, { recursive: true });
    await chmod(roDir, 0o555);
    if (process.getuid?.() !== 0) {
      await assert.rejects(() => createDirectory(roDir, 'denied'), /cannot create folder/);
    }
    await chmod(roDir, 0o755);
    await assert.rejects(() => listWorkspaceFiles({ cwd: join(dir, 'nope') }), /not a directory/);
    const extraDirs: string[] = [];
    for (let i = 0; i < 28; i += 1) {
      const r = join(dir, `ws-root-${i}`);
      await mkdir(r, { recursive: true });
      await writeFile(join(r, `f${i}.ts`), 'export {};');
      extraDirs.push(r);
    }
    const wsFilesRes = await listWorkspaceFiles({
      cwd: subDir,
      extraRoots: [subDir, join(dir, 'missing-extra'), ...extraDirs.slice(0, 7)],
    });
    assert.ok(wsFilesRes.files.length >= 1);
    for (const r of extraDirs.slice(7)) {
      await listWorkspaceFiles({ cwd: r });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('workspace directory indexing stays inside roots and keeps deterministic ordering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-fs-dirs-'));
  try {
    const plain = join(dir, 'plain');
    await mkdir(join(plain, 'src', 'ui'), { recursive: true });
    await mkdir(join(plain, 'empty-folder'), { recursive: true });
    await mkdir(join(plain, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(plain, '.hidden'), { recursive: true });
    await writeFile(join(plain, 'README.md'), '# readme\n');
    await writeFile(join(plain, 'src', 'ui', 'main.ts'), 'export {}\n');
    await writeFile(join(plain, 'node_modules', 'pkg', 'index.js'), 'module.exports = {}\n');
    await writeFile(join(plain, '.hidden', 'secret.ts'), 'export const secret = 1;\n');

    const listed = await listWorkspaceFiles({ cwd: plain, limit: 50 });
    const dirs = listed.files.filter((entry) => entry.kind === 'directory');
    assert.ok(dirs.some((entry) => entry.relPath === 'src'));
    assert.ok(dirs.some((entry) => entry.relPath === 'src/ui'));
    assert.ok(dirs.some((entry) => entry.relPath === 'empty-folder'));
    assert.ok(!dirs.some((entry) => entry.relPath.includes('node_modules')));
    assert.ok(!dirs.some((entry) => entry.relPath.split('/').some((part) => part.startsWith('.'))));
    for (const entry of listed.files) {
      assert.ok(entry.fullPath.startsWith(plain), `${entry.relPath} escaped root`);
      assert.ok(!entry.relPath.split('/').includes('..'));
      if (entry.kind === 'directory') assert.ok(entry.mentionPath.endsWith('/'));
    }
    const shallow = listed.files.filter((entry) => !entry.relPath.includes('/'));
    const firstFile = shallow.findIndex((entry) => entry.kind !== 'directory');
    if (firstFile >= 0) {
      assert.ok(
        shallow.slice(0, firstFile).every((entry) => entry.kind === 'directory'),
        'root directories rank before root files',
      );
    }

    const drill = await listWorkspaceFiles({ cwd: plain, query: 'src/', limit: 50 });
    const firstNonDir = drill.files.findIndex((entry) => entry.kind !== 'directory');
    if (firstNonDir >= 0) {
      assert.ok(
        drill.files.slice(0, firstNonDir).every((entry) => entry.kind === 'directory'),
        'drill-down boosts child folders before files',
      );
    }
    assert.ok(drill.files.every((entry) => entry.relPath.startsWith('src/')));
    assert.equal(drill.files[0]?.relPath, 'src/ui');
    assert.equal(drill.files.filter((entry) => entry.relPath === 'src').length, 0);

    // Git mode derives parent directories from tracked paths without extra FS walks.
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'packages', 'web'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await writeFile(join(repo, 'packages', 'web', 'app.ts'), 'export const app = true;\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    const gitListed = await listWorkspaceFiles({ cwd: repo, limit: 50 });
    const gitDirs = gitListed.files.filter((entry) => entry.kind === 'directory');
    assert.deepEqual(gitDirs.map((entry) => entry.relPath).sort(), ['packages', 'packages/web']);
    assert.ok(gitDirs.every((entry) => entry.fullPath.startsWith(repo)));

    const filesOnly = await listWorkspaceFiles({ cwd: repo, includeDirs: false, limit: 50 });
    assert.ok(filesOnly.files.every((entry) => entry.kind !== 'directory'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('server/git/*: git-runner, git-panel, and git-worktree cover all branches', async () => {
  // Pure parseNameStatusZ, parsePorcelainV2, and parseNumstatZ edge tokens
  fc.assert(
    fc.property(fc.stringMatching(/^[a-z0-9]{1,8}$/), fc.stringMatching(/^[a-z0-9]{1,8}$/), (a, b) => {
      const out = parseNameStatusZ(`R100\0${a}.ts\0${b}.ts\0C80\0c.ts\0d.ts\0badtoken\0M\0e.ts\0`);
      assert.equal(out.length, 3);
      assert.equal(out[0]?.oldPath, `${a}.ts`);
      assert.equal(out[0]?.path, `${b}.ts`);
      assert.equal(parsePorcelainV2('1 .M N... 100644 100644 100644 h1 h2 ../escape.ts\0').length, 0);
      assert.ok(parseNumstatZ(`1\t2\t\0old.ts\0${a}.ts\0`).has(`${a}.ts`));
    }),
    fcParams,
  );

  // git-runner edge branches via injected spawnFn (sync throw, timeout, async error event)
  const syncThrowRunner = createCliGitRunner({
    spawnFn: (() => {
      throw new Error('spawn sync boom');
    }) as never,
  });
  const syncRes = await syncThrowRunner.exec('/workspace', ['status']);
  assert.equal(syncRes.ok, false);

  const errEventRunner = createCliGitRunner({
    spawnFn: (() => {
      const ee = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: () => void;
      };
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.kill = () => {};
      queueMicrotask(() => ee.emit('error', new Error('enoent')));
      return ee;
    }) as never,
  });
  const errEvRes = await errEventRunner.exec(undefined, ['status']);
  assert.equal(errEvRes.ok, false);

  const timeoutRunner = createCliGitRunner({
    timeoutMs: 10,
    spawnFn: (() => {
      const ee = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: () => void;
      };
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.kill = () => {};
      return ee;
    }) as never,
  });
  const tRes = await timeoutRunner.exec(undefined, ['status']);
  assert.equal(tRes.ok, false);
  if (!tRes.ok) assert.equal(tRes.code, 'timeout');

  // Real temp git repository + unborn repo + linked worktree + non-git directory
  const dir = await mkdtemp(join(tmpdir(), 'web-git-edge-'));
  try {
    const nonGit = join(dir, 'plain');
    await mkdir(nonGit, { recursive: true });
    clearGitPanelCache();
    assert.equal((await readGitStatus(nonGit, { sessionId: 's', mode: 'uncommitted' })).state, 'error');
    assert.equal((await readGitHistory(nonGit)).state, 'error');

    // Unborn git repository with staged file (hits isUnbornHead diff --cached path lines 510-521)
    const unborn = join(dir, 'unborn');
    await mkdir(unborn, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: unborn });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: unborn });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: unborn });
    await writeFile(join(unborn, 'init.txt'), 'initial');
    execFileSync('git', ['add', 'init.txt'], { cwd: unborn });
    clearGitPanelCache();
    const unbornPatches = await readGitPatches(unborn, { sessionId: 's', mode: 'uncommitted' }, ['init.txt']);
    assert.equal(unbornPatches.state, 'ok');
    assert.equal(
      (await readGitBlob(unborn, 'old', 'init.txt', { sessionId: 's', mode: 'uncommitted' })).state,
      'ok',
    );

    // Committed repo + worktree lifecycle
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'sub'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await writeFile(join(repo, 'sub', 'a.txt'), 'line1\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'c1'], { cwd: repo });
    await writeFile(join(repo, 'sub', 'a.txt'), 'line2\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'c2'], { cwd: repo });
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

    clearGitPanelCache();
    // Invalid commit SHA branches across status, patch, blob
    const badShaStatus = await readGitStatus(repo, { sessionId: 's', mode: 'commit', commit: 'bad sha!' });
    assert.equal(badShaStatus.state === 'error' ? badShaStatus.code : undefined, 'invalid_commit');
    assert.equal(
      (await readGitPatches(repo, { sessionId: 's', mode: 'commit', commit: 'bad sha!' }, ['sub/a.txt']))
        .state,
      'error',
    );
    const badCommitStubRunner: GitRunner = {
      async exec() {
        return { ok: true, exitCode: 0, stdout: '', stderr: '', truncated: false };
      },
    };
    const badPatchRes = await readGitPatches(
      repo,
      { sessionId: 's', mode: 'commit', commit: 'bad sha!' },
      ['sub/a.txt'],
      badCommitStubRunner,
    );
    assert.equal(badPatchRes.state, 'ok');
    if (badPatchRes.state === 'ok') assert.equal(badPatchRes.fragments[0]?.state, 'error');
    const badShaBlob = await readGitBlob(repo, 'old', 'sub/a.txt', {
      sessionId: 's',
      mode: 'commit',
      commit: 'bad sha!',
    });
    assert.equal(badShaBlob.state === 'error' ? badShaBlob.code : undefined, 'invalid_commit');

    // Valid commit scope patch + blob old/new + unsafe path outside root
    assert.equal((await readGitStatus(repo, { sessionId: 's', mode: 'commit', commit: sha })).state, 'ok');
    assert.equal(
      (await readGitPatches(repo, { sessionId: 's', mode: 'commit', commit: sha }, ['sub/a.txt', '../evil']))
        .state,
      'ok',
    );
    assert.equal(
      (await readGitBlob(repo, 'old', 'sub/a.txt', { sessionId: 's', mode: 'commit', commit: sha })).state,
      'ok',
    );
    assert.equal(
      (await readGitBlob(repo, 'new', 'sub/a.txt', { sessionId: 's', mode: 'commit', commit: sha })).state,
      'ok',
    );
    const missingCommitBlob = await readGitBlob(repo, 'new', 'missing.txt', {
      sessionId: 's',
      mode: 'commit',
      commit: sha,
    });
    assert.equal(missingCommitBlob.state === 'error' ? missingCommitBlob.code : undefined, 'git-failed');
    const evilBlob = await readGitBlob(repo, 'new', '../evil', { sessionId: 's', mode: 'uncommitted' });
    assert.equal(evilBlob.state === 'error' ? evilBlob.code : undefined, 'unsafe-path');
    const missingBlob = await readGitBlob(repo, 'new', 'missing.txt', {
      sessionId: 's',
      mode: 'uncommitted',
    });
    assert.equal(missingBlob.state === 'error' ? missingBlob.code : undefined, 'unreadable');

    // Worktree create errors (invalid branch, existing branch failure 252-253), subworkspace resolution, suffix collision (-2), and remove
    await assert.rejects(() => createGitWorktree(repo, { branch: '   ' }), /cannot be empty/);
    await assert.rejects(() => createGitWorktree(repo, { branch: 'main' }), /could not create git worktree/);
    await assert.rejects(() => createGitWorktree(nonGit, { branch: 'feat' }), /not inside a git repository/);
    await assert.rejects(() => createGitWorktree(repo, { branch: 'bad..branch' }), /invalid git branch/);
    // Fake runner for git show failure in commit mode (376-380) & readGitContext nonexistent realpath fallback (741, 751, 754)
    const showFailRunner: GitRunner = {
      async exec(_cwd, args) {
        if (args.includes('--numstat'))
          return { ok: true, exitCode: 0, stdout: '', stderr: '', truncated: false };
        return { ok: true, exitCode: 1, stdout: '', stderr: 'bad commit obj', truncated: false };
      },
    };
    const showFailStatus = await readGitStatus(
      repo,
      { sessionId: 's', mode: 'commit', commit: sha },
      showFailRunner,
    );
    assert.equal(showFailStatus.state === 'error' ? showFailStatus.code : undefined, 'git-failed');
    const fakeCtxRunner: GitRunner = {
      async exec() {
        return { ok: true, exitCode: 0, stdout: 'no-top\nno-git\nno-common\n', stderr: '', truncated: false };
      },
    };
    assert.equal((await readGitContext(repo, fakeCtxRunner)).isGitRepo, true);
    // Pre-create collision dir so suffix `-2` path runs
    await mkdir(join(dir, 'repo--feat-1'), { recursive: true });
    const wt1 = await createGitWorktree(repo, { branch: 'feat-1', baseBranch: 'main' });
    // Missing created worktree from inspectFn hits synthetic worktree descriptor fallback (lines 262-267)
    const wtFallback = await createGitWorktree(
      repo,
      { branch: 'feat-fb', baseBranch: 'main' },
      async () => [],
    );
    assert.equal(wtFallback.branch, 'feat-fb');
    await removeGitWorktree(wtFallback.cwd, true);
    const subws = await resolveWorkspaceSubworkspaces([join(wt1.cwd), repo]);
    assert.ok(subws.some((s) => s.kind === 'worktree'));
    assert.ok((await readGitContext(wt1.cwd)).isLinkedWorktree);
    assert.ok((await readGitContext(join(repo, 'sub'))).relativeSubdir === 'sub');
    // Uncommitted change makes removeGitWorktree fail once, then force removes it
    await writeFile(join(wt1.cwd, 'dirty.txt'), 'dirty');
    await assert.rejects(() => removeGitWorktree(wt1.cwd, false), /could not remove/);
    await assert.rejects(() => removeGitWorktree(repo, false), /primary git working tree/);
    await assert.rejects(() => removeGitWorktree(nonGit, false), /not a registered/);
    await removeGitWorktree(wt1.cwd, true);

    // Custom stub GitRunner to cover numstat failure, oversized patch cap (>256KiB), git-failed exit!=0, and runner error
    const failRunner: GitRunner = {
      async exec(_cwd, args) {
        if (args.includes('log'))
          return { ok: true, exitCode: 128, stdout: '', stderr: 'fatal: bad obj', truncated: false };
        if (args.includes('--numstat')) return { ok: false, code: 'cap', message: 'too big' };
        if (args.includes('show') && args.includes('--name-status'))
          return { ok: false, code: 'timeout', message: 'slow' };
        if (args.includes('status'))
          return { ok: true, exitCode: 128, stdout: '', stderr: 'fatal: other', truncated: false };
        return { ok: true, exitCode: 1, stdout: '', stderr: 'err', truncated: false };
      },
    };
    const histFail = await readGitHistory(repo, failRunner);
    assert.equal(histFail.state === 'error' ? histFail.code : undefined, 'git-failed');
    const commitFailStatus = await readGitStatus(
      repo,
      { sessionId: 's', mode: 'commit', commit: sha },
      failRunner,
    );
    assert.equal(commitFailStatus.state === 'error' ? commitFailStatus.code : undefined, 'git-failed');
    const uncommittedFailStatus = await readGitStatus(
      repo,
      { sessionId: 's', mode: 'uncommitted' },
      failRunner,
    );
    assert.equal(
      uncommittedFailStatus.state === 'error' ? uncommittedFailStatus.code : undefined,
      'git-failed',
    );
    assert.equal(
      (await readGitPatches(repo, { sessionId: 's', mode: 'uncommitted' }, ['sub/a.txt'], failRunner)).state,
      'error',
    );

    const statusErrRunner: GitRunner = {
      async exec(_cwd, args) {
        if (args.includes('status')) return { ok: false, code: 'timeout', message: 'timeout' };
        return { ok: true, exitCode: 0, stdout: '0\t0\ta\0', stderr: '', truncated: false };
      },
    };
    const timeoutStatus = await readGitStatus(repo, { sessionId: 's', mode: 'uncommitted' }, statusErrRunner);
    assert.equal(timeoutStatus.state === 'error' ? timeoutStatus.code : undefined, 'timeout');

    const overCapRunner: GitRunner = {
      async exec(_cwd, args) {
        if (args.includes('--numstat'))
          return { ok: true, exitCode: 0, stdout: '1\t0\ta.txt\0', stderr: '', truncated: false };
        if (args.includes('diff') || args.includes('show')) {
          return {
            ok: true,
            exitCode: 0,
            stdout: `+${'x'.repeat(512 * 1024 + 16)}`,
            stderr: '',
            truncated: false,
          };
        }
        return { ok: true, exitCode: 0, stdout: '', stderr: '', truncated: false };
      },
    };
    const overRes = await readGitPatches(
      repo,
      { sessionId: 's', mode: 'uncommitted' },
      ['a.txt'],
      overCapRunner,
    );
    assert.equal(overRes.state, 'ok');
    if (overRes.state === 'ok') assert.equal(overRes.fragments[0]?.state, 'over-cap');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
