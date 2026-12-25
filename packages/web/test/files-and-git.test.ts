import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type {
  GitPanelBlobOutcome,
  GitPanelHistoryOutcome,
  GitPanelPatchesOutcome,
  GitPanelStatusOutcome,
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
  SessionGitContext,
} from '@dirijen/web-sdk';
import {
  buildPromptReference,
  composePromptWithReferences,
  insertReferenceToken,
  removeReferenceToken,
} from '@dirijen/web-sdk';
import {
  buildExpandedRows,
  buildSplitPairs,
  changedSpanBetween,
  parseGitPatches,
} from '../src/client/git/patch-parser.ts';
import { formatMiddlePath } from '../src/client/lib/path-format.ts';
import {
  COMPACT_PIN_LIMIT,
  DEFAULT_PINNED_PANELS,
  MAX_PINNED_PANELS,
  PIN_LIMIT_MESSAGE,
  PIN_UNKNOWN_MESSAGE,
  pinRightPanel,
  seedPinnedPanels,
  unpinRightPanel,
  visiblePinnedPanels,
} from '../src/client/panels/panel-pins.ts';
import { parsePorcelainBranchHeadersZ } from '../src/server/git/git-panel.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession } from './helpers.ts';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args]);
  return stdout;
}

async function initRepoWithCommit(dir: string): Promise<string> {
  await git(dir, 'init');
  await git(dir, 'config', 'user.email', 'test@example.com');
  await git(dir, 'config', 'user.name', 'Test User');
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'src', 'app.ts'),
    'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'utf8',
  );
  await writeFile(join(dir, 'README.md'), '# Project\n\nInitial readme.\n', 'utf8');
  await git(dir, 'add', '.');
  await git(dir, 'commit', '-m', 'Initial commit');
  return (await git(dir, 'rev-parse', 'HEAD')).trim();
}

test('parseGitPatches, buildSplitPairs, and changedSpanBetween handle multi-file diffs', () => {
  const raw = [
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1,3 +1,4 @@',
    ' export const a = 1;',
    '-export const b = 2;',
    '+export const b = 42;',
    '+export const extra = true;',
    ' export const c = 3;',
  ].join('\n');

  const parsed = parseGitPatches(raw);
  assert.equal(parsed.length, 1);
  const file = parsed[0];
  assert.ok(file);
  assert.equal(file.name, 'src/app.ts');
  assert.equal(file.hunks.length, 1);
  const hunk = file.hunks[0];
  assert.ok(hunk);
  assert.equal(hunk.rows.length, 5);

  const pairs = buildSplitPairs(hunk.rows);
  assert.equal(pairs.length, 4);
  assert.equal(pairs[1]?.left?.text, 'export const b = 2;');
  assert.equal(pairs[1]?.right?.text, 'export const b = 42;');
  assert.equal(pairs[2]?.left, null);
  assert.equal(pairs[2]?.right?.text, 'export const extra = true;');

  const span = changedSpanBetween('export const b = 2;', 'export const b = 99;');
  assert.ok(span);
  assert.equal('export const b = 2;'.slice(span.aStart, span.aEnd), '2');
  assert.equal('export const b = 99;'.slice(span.bStart, span.bEnd), '99');
});

test('buildExpandedRows clamps expansion at adjacent hunk bounds so rows never overlap', () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const parsed = parseGitPatches(
    [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,3 +1,3 @@',
      ' line 1',
      '-line 2',
      '+line 2 edited',
      ' line 3',
      '@@ -14,3 +14,3 @@',
      ' line 14',
      '-line 15',
      '+line 15 edited',
      ' line 16',
    ].join('\n'),
  );
  const hunks = parsed[0]?.hunks ?? [];
  assert.equal(hunks.length, 2);
  const [h0, h1] = hunks;
  assert.ok(h0 && h1);

  const below = buildExpandedRows({
    direction: 'below',
    count: 20,
    hunk: h0,
    oldLines: lines,
    newLines: lines,
    maxNewLine: h1.additionStart - 1,
  });
  assert.equal(below.length, 10);
  assert.equal(below[0]?.newLine, 4);
  assert.equal(below[below.length - 1]?.newLine, 13);

  const above = buildExpandedRows({
    direction: 'above',
    count: 20,
    hunk: h1,
    oldLines: lines,
    newLines: lines,
    minOldLine: h0.deletionStart + h0.deletionCount,
  });
  assert.equal(above.length, 10);
  assert.equal(above[0]?.oldLine, 4);
  assert.equal(above[above.length - 1]?.oldLine, 13);
});

test('prompt-reference helpers build, insert, remove, and compose rich mentions', () => {
  const ref = buildPromptReference({
    kind: 'git-diff',
    label: '/repo/src/app.ts',
    range: { start: 10, end: 12 },
    context: 'commit abc1234',
    text: '+const b = 42;',
  });
  assert.ok(ref);
  assert.equal(ref.name, 'app.ts:10-12');
  assert.equal(ref.detail, '/repo/src/app.ts:10-12 in commit abc1234');
  assert.equal(ref.token, '@app.ts:10-12');

  const inserted = insertReferenceToken('Explain', ref, 7);
  assert.equal(inserted.text, 'Explain @app.ts:10-12 ');
  const composed = composePromptWithReferences(inserted.text, [ref]);
  assert.match(composed, /^Explain app\.ts:10-12\n\n\/repo\/src\/app\.ts:10-12 in commit abc1234/);
  assert.match(composed, /\+const b = 42;/);

  const removed = removeReferenceToken(inserted.text, ref);
  assert.equal(removed.trim(), 'Explain');
});

test('panel-pins policy seeds defaults, enforces MAX_PINNED_PANELS=3, and filters rail visibility', () => {
  assert.equal(MAX_PINNED_PANELS, 3);
  assert.deepEqual(seedPinnedPanels(null), DEFAULT_PINNED_PANELS);
  assert.deepEqual(seedPinnedPanels([]), []);
  assert.deepEqual(seedPinnedPanels(['logs', 'unknown', 'files', 'logs']), ['logs', 'files']);

  const refused = pinRightPanel(['files', 'git', 'overview'], 'logs');
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.error, PIN_LIMIT_MESSAGE);

  const unknown = pinRightPanel(['files'], 'bogus');
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.error, PIN_UNKNOWN_MESSAGE);

  const afterUnpin = unpinRightPanel(['files', 'git', 'overview'], 'git');
  assert.deepEqual(afterUnpin, ['files', 'overview']);

  const pinned = pinRightPanel(afterUnpin, 'logs');
  assert.equal(pinned.ok, true);
  if (pinned.ok) assert.deepEqual(pinned.pinned, ['files', 'overview', 'logs']);

  // Without a session, session-only pins ('files') are hidden from the rail
  assert.deepEqual(
    visiblePinnedPanels(['files', 'overview', 'logs'], false, null, MAX_PINNED_PANELS).map((p) => p.id),
    ['overview', 'logs'],
  );

  // Compact limit keeps active pinned panel reachable
  assert.deepEqual(
    visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', COMPACT_PIN_LIMIT).map((p) => p.id),
    ['files', 'overview'],
  );
  assert.deepEqual(
    visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', 1).map((p) => p.id),
    ['overview'],
  );
  // Non-positive limits hide all pins, including an active pinned overflow panel.
  assert.deepEqual(visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', 0), []);
  assert.deepEqual(visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', -1), []);
  assert.deepEqual(visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', Number.NaN), []);
});

test('session files routes list, read, search, stream ranges, and reject traversal/symlinks', async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), 'dirijen-files-api-'));
  const outsideFile = join(tmpdir(), `dirijen-outside-${Date.now()}.txt`);
  t.after(async () => {
    await rm(projectDir, { recursive: true, force: true });
    await rm(outsideFile, { force: true });
  });

  await mkdir(join(projectDir, 'src'), { recursive: true });
  await writeFile(join(projectDir, '.secret'), 'hidden\n', 'utf8');
  await writeFile(join(projectDir, 'src', 'hello.ts'), 'export const msg = "hello world";\n', 'utf8');
  await writeFile(join(projectDir, 'src', 'page.html'), '<script>alert(1)</script>', 'utf8');
  await writeFile(join(projectDir, 'src', 'bin.dat'), Buffer.from([0, 1, 2, 3, 0]));
  await writeFile(outsideFile, 'outside secret', 'utf8');
  await symlink(outsideFile, join(projectDir, 'escape-link.txt'));

  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] } });
  t.after(() => booted.dispose());

  const created = await createTestSession(booted, { adapterId: 'demo', cwd: projectDir });
  assert.equal(created.status, 201);
  const sid = created.body.id;

  // List hides dotfiles by default
  const listDefault = await booted.call<SessionFilesListData>(`/api/sessions/${sid}/files`);
  assert.equal(listDefault.status, 200);
  assert.ok(!listDefault.body.entries.some((e) => e.name === '.secret'));
  assert.equal(listDefault.body.entries.find((e) => e.name === 'escape-link.txt')?.kind, 'symlink');

  // List with hidden=1 includes dotfiles
  const listHidden = await booted.call<SessionFilesListData>(`/api/sessions/${sid}/files?hidden=1`);
  assert.equal(listHidden.status, 200);
  assert.ok(listHidden.body.entries.some((e) => e.name === '.secret'));

  // Read text file
  const readTs = await booted.call<SessionFilesTextData>(`/api/sessions/${sid}/files/read?path=src/hello.ts`);
  assert.equal(readTs.status, 200);
  assert.equal(readTs.body.binary, false);
  assert.match(readTs.body.text, /hello world/);

  // Binary file detection
  const readBin = await booted.call<SessionFilesTextData>(`/api/sessions/${sid}/files/read?path=src/bin.dat`);
  assert.equal(readBin.status, 200);
  assert.equal(readBin.body.binary, true);

  // Search files
  const search = await booted.call<SessionFilesSearchData>(`/api/sessions/${sid}/files/search?q=hello`);
  assert.equal(search.status, 200);
  assert.equal(search.body.matches[0]?.path, 'src/hello.ts');

  // Download with byte Range
  const rangeRes = await booted.fetch(`/api/sessions/${sid}/files/download?path=src/hello.ts`, {
    headers: { range: 'bytes=0-5' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), 'export');

  // HTML download forces attachment disposition
  const htmlRes = await booted.fetch(`/api/sessions/${sid}/files/download?path=src/page.html`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-disposition') ?? '', /^attachment;/);

  // Traversal & symlink rejection
  const traversal = await booted.call(`/api/sessions/${sid}/files/read?path=../etc/passwd`);
  assert.equal(traversal.status, 400);
  const symlinkRead = await booted.call(`/api/sessions/${sid}/files/read?path=escape-link.txt`);
  assert.equal(symlinkRead.status, 403);
});

test('session git routes read history, uncommitted + commit status/patch/blob, and handle unborn HEAD', async (t) => {
  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-git-api-'));
  const unbornDir = await mkdtemp(join(tmpdir(), 'dirijen-git-unborn-'));
  t.after(async () => {
    await rm(repoDir, { recursive: true, force: true });
    await rm(unbornDir, { recursive: true, force: true });
  });

  const firstSha = await initRepoWithCommit(repoDir);
  await writeFile(
    join(repoDir, 'src', 'app.ts'),
    'export const a = 1;\nexport const b = 99;\nexport const c = 3;\n',
    'utf8',
  );
  await writeFile(join(repoDir, 'notes.txt'), 'untracked note\n', 'utf8');

  await git(unbornDir, 'init');
  await writeFile(join(unbornDir, 'fresh.txt'), 'hello\n', 'utf8');

  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] } });
  t.after(() => booted.dispose());

  const s1 = (await createTestSession(booted, { adapterId: 'demo', cwd: repoDir })).body.id as string;

  const history = await booted.call<GitPanelHistoryOutcome>(`/api/sessions/${s1}/git/history`);
  assert.equal(history.status, 200);
  assert.equal(history.body.state, 'ok');
  if (history.body.state === 'ok') {
    assert.equal(history.body.commits[0]?.sha, firstSha);
  }

  const status = await booted.call<GitPanelStatusOutcome>(`/api/sessions/${s1}/git/status?mode=uncommitted`);
  assert.equal(status.status, 200);
  assert.equal(status.body.state, 'ok');
  if (status.body.state === 'ok') {
    assert.ok(status.body.files.some((f) => f.path === 'src/app.ts' && f.status === 'M'));
    assert.ok(status.body.files.some((f) => f.path === 'notes.txt' && f.untracked));
  }

  const patch = await booted.call<GitPanelPatchesOutcome>(
    `/api/sessions/${s1}/git/patch?mode=uncommitted&path=src/app.ts&path=notes.txt`,
  );
  assert.equal(patch.status, 200);
  assert.equal(patch.body.state, 'ok');
  if (patch.body.state === 'ok') {
    assert.match(patch.body.patches, /\+export const b = 99;/);
    assert.match(patch.body.patches, /\+untracked note/);
  }

  const blob = await booted.call<GitPanelBlobOutcome>(
    `/api/sessions/${s1}/git/blob?mode=uncommitted&side=old&path=src/app.ts`,
  );
  assert.equal(blob.status, 200);
  assert.equal(blob.body.state, 'ok');
  if (blob.body.state === 'ok') {
    assert.match(blob.body.text, /export const b = 2;/);
  }

  const commitStatus = await booted.call<GitPanelStatusOutcome>(
    `/api/sessions/${s1}/git/status?mode=commit&commit=${firstSha}`,
  );
  assert.equal(commitStatus.status, 200);
  assert.equal(commitStatus.body.state, 'ok');
  if (commitStatus.body.state === 'ok') {
    assert.ok(commitStatus.body.files.some((f) => f.path === 'src/app.ts' && f.status === 'A'));
  }

  // Unborn HEAD repo should not error on history or status
  const s2 = (await createTestSession(booted, { adapterId: 'demo', cwd: unbornDir })).body.id as string;

  const unbornHistory = await booted.call<GitPanelHistoryOutcome>(`/api/sessions/${s2}/git/history`);
  assert.equal(unbornHistory.status, 200);
  assert.deepEqual(unbornHistory.body, { state: 'ok', commits: [] });

  const unbornStatus = await booted.call<GitPanelStatusOutcome>(
    `/api/sessions/${s2}/git/status?mode=uncommitted`,
  );
  assert.equal(unbornStatus.status, 200);
  assert.equal(unbornStatus.body.state, 'ok');
  if (unbornStatus.body.state === 'ok') {
    assert.ok(unbornStatus.body.files.some((f) => f.path === 'fresh.txt' && f.untracked));
  }

  // Detailed cwd + branch context: repo root, subfolder, branch, HEAD, dirty count.
  const ctx = await booted.call<SessionGitContext>(`/api/sessions/${s1}/git/context`);
  assert.equal(ctx.status, 200);
  assert.equal(ctx.body.isGitRepo, true);
  assert.equal(typeof ctx.body.branch, 'string');
  assert.equal(ctx.body.headShortSha, firstSha.slice(0, 7));
  assert.equal(ctx.body.changedCount, 2);
  assert.equal(ctx.body.relativeSubdir, undefined);
  assert.equal(ctx.body.isLinkedWorktree, false);

  const sSub = (await createTestSession(booted, { adapterId: 'demo', cwd: join(repoDir, 'src') })).body
    .id as string;
  const subCtx = await booted.call<SessionGitContext>(`/api/sessions/${sSub}/git/context`);
  assert.equal(subCtx.body.isGitRepo, true);
  assert.equal(subCtx.body.relativeSubdir, 'src');

  const unbornCtx = await booted.call<SessionGitContext>(`/api/sessions/${s2}/git/context`);
  assert.equal(unbornCtx.body.isGitRepo, true);
  assert.equal(unbornCtx.body.unborn, true);
});

test('parsePorcelainBranchHeadersZ reads branch, detached HEAD, upstream and ahead/behind', () => {
  const onBranch = parsePorcelainBranchHeadersZ(
    '# branch.oid 6fa21f8aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0# branch.head feat/ui\0# branch.upstream origin/feat/ui\0# branch.ab +2 -1\0',
  );
  assert.equal(onBranch.branch, 'feat/ui');
  assert.equal(onBranch.headShortSha, '6fa21f8');
  assert.equal(onBranch.upstream, 'origin/feat/ui');
  assert.equal(onBranch.ahead, 2);
  assert.equal(onBranch.behind, 1);

  const detached = parsePorcelainBranchHeadersZ(
    '# branch.oid 6fa21f8aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0# branch.head (detached)\0',
  );
  assert.equal(detached.branch, null);
  assert.equal(detached.detached, true);

  const unborn = parsePorcelainBranchHeadersZ('# branch.oid (initial)\0# branch.head main\0');
  assert.equal(unborn.unborn, true);
  assert.equal(unborn.branch, 'main');
});

test('browser e2e: Files and Git Changes panels preview content and mention selected lines into composer', {
  timeout: 90_000,
}, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-files-git-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await initRepoWithCommit(repoDir);
  await writeFile(
    join(repoDir, 'src', 'app.ts'),
    'export const a = 1;\nexport const b = 777;\nexport const c = 3;\n',
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    // Session creation (fixture subprocess + handshake) can take seconds
    // under full-suite parallel load; wait for the route before driving
    // session-scoped panels instead of burning the click budget on it.
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });

    // 1. Verify top bar launcher uses a single stable Inspector toggle button, and right Inspector owns its vertical icon rail
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelectorAll('[data-ui="panel-launcher-pin-btn"]').length === 1`,
        ),
      { label: 'Single stable icon-only Inspector toggle button visible in top bar' },
    );
    const iconsAreLabelFree = await browser.evaluate<boolean>(`
      Array.from(document.querySelectorAll('[data-ui="panel-launcher-pin-btn"]')).every((el) => (el.textContent ?? '').trim() === '')
    `);
    assert.equal(iconsAreLabelFree, true);

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    const rightPanelTabbedView = await browser.evaluate<boolean>(`
      (() => {
        const aside = document.querySelector('aside[aria-label="Inspector"]');
        return aside !== null && aside.getAttribute('data-panel-active') === 'files' && aside.querySelector('[data-ui="inspector-tabs"][role="tablist"]') !== null;
      })()
    `);
    assert.equal(rightPanelTabbedView, true);

    // Expand panel to >= 640px so Files & Git render their resizable 2-pane split layouts.
    await browser.clickSelector('button[aria-label="Expand panel"]');

    // Open src directory and src/app.ts
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('README.md')`), {
      label: 'Files browser lists workspace entries',
    });
    await browser.clickButtonByText('src', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('app.ts')`), {
      label: 'Files browser navigates into src/',
    });
    await browser.clickButtonByText('app.ts', { rootSelector: '[data-ui="files-browser"]' });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('button[aria-label="Select line 2"]') !== null`),
      { label: 'Code preview renders line numbers' },
    );

    const filesSideOrder = await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`
          (() => {
            const preview = document.querySelector('[data-ui="files-preview"]');
            const browserEl = document.querySelector('[data-ui="files-browser"]');
            if (!(preview instanceof HTMLElement) || !(browserEl instanceof HTMLElement)) return false;
            return browserEl.getBoundingClientRect().left < preview.getBoundingClientRect().left;
          })()
        `),
      { label: 'wide Files panel places browser left of the preview' },
    );
    assert.equal(filesSideOrder, true);

    // Verify file header actions and code toolbar options render as clean dropdowns
    assert.equal(
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="file-preview-actions"]') !== null && document.querySelector('[data-ui="code-preview-options"]') !== null`,
      ),
      true,
    );
    await browser.clickSelector('[data-ui="code-preview-options"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('Find in file')`),
      { label: 'Code options dropdown opens with Find, Wrap, and Copy actions' },
    );
    await browser.clickSelector('[data-ui="code-find-toggle"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('input[aria-label="Find text in file"]') !== null`),
      { label: 'Find bar opens from Code options dropdown' },
    );

    // Select line 2 via gutter and click Mention
    await browser.clickSelector('button[aria-label="Select line 2"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="code-mention-pill"]') !== null`),
      { label: 'Code line mention pill appears' },
    );
    await browser.clickButtonByText('Mention', { rootSelector: '[data-ui="code-mention-pill"]' });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="composer-input"]')?.textContent ?? '').includes('app.ts:2')`,
        ),
      { label: 'Code line mention chip added to composer' },
    );

    // 2. Switch to Git Changes from the inspector's own tab strip
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="git"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="git-panel"]')?.textContent?.includes('app.ts') ?? false`,
        ),
      { label: 'Git panel shows modified src/app.ts' },
    );
    await browser.clickButtonByText('app.ts', { rootSelector: '[data-ui="git-files-rail"]' });

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="git-panel-diff-row"]') !== null`),
      { label: 'Git diff rows rendered' },
    );

    // Confirm changed files rail sits on the left, git diff content sits on the right, Options dropdown exists, and unified gutter uses a single line-number column
    const gitSideOrder = await browser.evaluate<boolean>(`
      (() => {
        const diffRow = document.querySelector('[data-ui="git-panel-diff-row"]');
        const rail = document.querySelector('[data-ui="git-files-rail"]');
        const options = document.querySelector('[data-ui="git-diff-options"]');
        if (!(diffRow instanceof HTMLElement) || !(rail instanceof HTMLElement) || options === null) return false;
        const singleGutter = diffRow.querySelectorAll('[data-ui="git-diff-line-num"]').length === 1;
        return singleGutter && rail.getBoundingClientRect().left < diffRow.getBoundingClientRect().left;
      })()
    `);
    assert.equal(gitSideOrder, true);

    // Click the gutter line number of the added diff row containing 777 and click Mention
    await browser.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('[data-ui="git-panel-diff-row"]'));
      const target = rows.find((el) => (el.textContent ?? '').includes('777'));
      const gutter = target?.querySelector('[data-ui="git-diff-line-num"]');
      if (!(gutter instanceof HTMLElement)) throw new Error('missing diff gutter for 777');
      gutter.click();
    })()`);

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="git-panel-mention"]') !== null`),
      { label: 'Git diff mention floating pill appears' },
    );
    await browser.clickSelector('[data-ui="git-panel-mention-button"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelectorAll('[data-ui="composer-input"] button').length >= 2)`,
        ),
      { label: 'Both file and git diff mentions present in composer' },
    );

    // Restore chat beside inspector, then send prompt and verify transcript contains both references
    await browser.clickSelector('button[aria-label="Restore panel width"]');
    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.body.innerText.includes('src/app.ts:2') && document.body.innerText.includes('The tree has 42 TypeScript files')`,
        ),
      { timeoutMs: 8_000, label: 'Sent prompt with file & git mentions completes turn' },
    );

    // 3. Switch to Logs & Tools directly via Inspector header tabs inside DetailPanel
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="logs"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.getAttribute('data-panel-active') === 'logs'`,
        ),
      { label: 'Inspector header tab switches directly to Logs' },
    );
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="overview"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.getAttribute('data-panel-active') === 'overview'`,
        ),
      { label: 'Inspector rail tab switches directly to merged Session panel' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: Files viewer virtualizes large text and formats minified JSON without lag', {
  timeout: 90_000,
}, async (t) => {
  const binary = await findChromiumBinary();
  if (binary === null) {
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-large-files-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await initRepoWithCommit(repoDir);

  const logLines = Array.from({ length: 5000 }, (_, idx) =>
    idx === 4499 ? 'line 4500 target-needle-hit' : `line ${idx + 1} normal log payload`,
  );
  await writeFile(join(repoDir, 'big.log'), `${logLines.join('\n')}\n`, 'utf8');

  const bigJson = JSON.stringify({
    items: Array.from({ length: 1200 }, (_, idx) => ({
      id: idx + 1,
      label: `entry-${idx + 1}-${'payload'.repeat(6)}`,
    })),
  });
  await writeFile(join(repoDir, 'minified.json'), bigJson, 'utf8');

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    // Session creation (fixture subprocess + handshake) can take seconds
    // under full-suite parallel load; wait for the route before driving
    // session-scoped panels instead of burning the click budget on it.
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('big.log')`), {
      label: 'Files browser lists big.log and minified.json',
    });

    // 1. Open 5,000-line log file and verify virtualized DOM bounds + Find jump
    await browser.clickButtonByText('big.log', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="code-large-file-banner"]') !== null && document.querySelectorAll('[data-line-number]').length > 0`,
        ),
      { label: 'Large log file opens in virtualized mode' },
    );

    const logRowCount = await browser.evaluate<number>(
      `document.querySelectorAll('[data-line-number]').length`,
    );
    assert.equal(logRowCount < 150, true, `expected virtualized DOM rows (<150), got ${logRowCount}`);

    await browser.clickSelector('[data-ui="code-preview-options"]');
    await browser.clickSelector('[data-ui="code-find-toggle"]');
    await browser.fillSelector('input[aria-label="Find text in file"]', 'target-needle-hit');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-line-number="4500"]') !== null`),
      { label: 'Find jumps virtualized viewer cleanly to line 4500' },
    );

    // 2. Return to file browser and open minified single-line JSON file
    await browser.clickSelector('button[aria-label="Back to files"]');
    await browser.clickButtonByText('minified.json', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="expand-long-line"]') !== null && document.querySelector('[data-ui="code-preview-options"]') !== null`,
        ),
      { label: 'Minified JSON trims oversized single line and shows Options dropdown' },
    );

    await browser.clickSelector('[data-ui="code-preview-options"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="code-json-format-toggle"]') !== null`),
      { label: 'Format JSON item appears inside Options dropdown' },
    );
    await browser.clickSelector('[data-ui="code-json-format-toggle"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="code-large-file-banner"]')?.textContent ?? '').includes('Showing formatted JSON') && document.querySelectorAll('[data-line-number]').length < 150`,
        ),
      { label: 'Formatted JSON renders virtually with bounded DOM rows' },
    );

    await browser.clickSelector('[data-ui="code-preview-options"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="code-json-format-toggle"]') !== null`),
      { label: 'Format JSON item reopens in Options dropdown' },
    );
    await browser.clickSelector('[data-ui="code-json-format-toggle"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="expand-long-line"]') !== null`),
      { label: 'Toggling back restores raw minified JSON safely' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: Git panel expands multi-hunk gaps cleanly and loads untracked files beyond 40-file cap', async (t) => {
  const binary = await findChromiumBinary();
  if (binary === null) {
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-git-untracked-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));

  await git(repoDir, 'init');
  await git(repoDir, 'config', 'user.email', 'test@example.com');
  await git(repoDir, 'config', 'user.name', 'Test User');
  await mkdir(join(repoDir, 'extra'), { recursive: true });

  const baseLines = Array.from({ length: 90 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
  await writeFile(join(repoDir, 'a-multi.ts'), `${baseLines.join('\n')}\n`, 'utf8');
  for (let i = 1; i <= 45; i += 1) {
    const pad = String(i).padStart(2, '0');
    await writeFile(join(repoDir, 'extra', `f${pad}.ts`), `export const f${pad} = ${i};\n`, 'utf8');
  }
  await git(repoDir, 'add', '.');
  await git(repoDir, 'commit', '-m', 'Initial files');

  // Modify a-multi.ts at two separated regions (creating a multi-hunk gap) + 45 other files
  const editedLines = [...baseLines];
  editedLines[4] = 'export const line5 = 555;';
  editedLines[79] = 'export const line80 = 888;';
  await writeFile(join(repoDir, 'a-multi.ts'), `${editedLines.join('\n')}\n`, 'utf8');
  for (let i = 1; i <= 45; i += 1) {
    const pad = String(i).padStart(2, '0');
    await writeFile(join(repoDir, 'extra', `f${pad}.ts`), `export const f${pad} = ${i + 100};\n`, 'utf8');
  }
  // Untracked file positioned beyond index 40 in git status
  await writeFile(
    join(repoDir, 'z-untracked.ts'),
    'export const freshUntracked = true;\nexport const count = 2;\n',
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    // Session creation (fixture subprocess + handshake) can take seconds
    // under full-suite parallel load; wait for the route before driving
    // session-scoped panels instead of burning the click budget on it.
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="git"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="git-files-rail"]')?.textContent?.includes('z-untracked.ts') ?? false`,
        ),
      { label: 'Git rail lists 47 changed/untracked files including z-untracked.ts' },
    );

    // Select multi-hunk file and verify unified hunk gap divider + expansion without duplicate rows
    await browser.clickButtonByText('a-multi.ts', { rootSelector: '[data-ui="git-files-rail"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelectorAll('[data-ui="git-diff-hunk"]').length === 2 && document.querySelectorAll('[data-ui="git-diff-expand-below"]').length === 2`,
        ),
      { label: 'Multi-hunk diff renders 2 hunks cleanly (divider + trailing expander)' },
    );

    // Click the divider's "Show 20 below" button and confirm hidden line count shrinks and rows stay unique
    await browser.clickSelector('[data-ui="git-diff-expand-below"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelectorAll('[data-ui="git-panel-diff-row"]').length >= 30`),
      { label: 'Expanding inter-hunk gap inserts context rows' },
    );
    const hasDuplicateContextLines = await browser.evaluate<boolean>(`
      (() => {
        const rows = Array.from(document.querySelectorAll('[data-ui="git-diff-hunk"] [data-ui="git-panel-diff-row"]'));
        const contextNums = rows
          .filter((el) => !el.textContent?.includes('−') && !el.textContent?.includes('+'))
          .map((el) => el.querySelector('[data-ui="git-diff-line-num"]')?.textContent?.trim())
          .filter((n) => n && n.length > 0);
        return new Set(contextNums).size !== contextNums.length;
      })()
    `);
    assert.equal(hasDuplicateContextLines, false);
    const showsRawHunkHeader = await browser.evaluate<boolean>(
      `(document.querySelector('[data-ui="git-diff-view"]')?.textContent ?? '').includes('@@ ')`,
    );
    assert.equal(showsRawHunkHeader, false);

    // Return to changed files list, select untracked file beyond the 40-file initial batch and verify diff loads on demand
    await browser.clickSelector('button[aria-label="Back to changed files"]');
    await browser.clickButtonByText('z-untracked.ts', { rootSelector: '[data-ui="git-files-rail"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="git-diff-view"]')?.textContent ?? '').includes('freshUntracked')`,
        ),
      { label: 'Untracked file beyond index 40 loads its added diff hunks on demand' },
    );

    const untrackedHasTrailingButton = await browser.evaluate<boolean>(
      `document.querySelector('[data-ui="git-diff-expand-below"]') !== null`,
    );
    assert.equal(untrackedHasTrailingButton, false);

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: file preview and git diff viewers scroll inside the panel instead of growing it', {
  timeout: 90_000,
}, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-scroll-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await initRepoWithCommit(repoDir);
  const manyLines = Array.from({ length: 400 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n');
  // long.ts is a brand-new file; app.ts replaces a committed one with a large diff.
  await writeFile(join(repoDir, 'src', 'long.ts'), manyLines, 'utf8');
  await writeFile(join(repoDir, 'src', 'app.ts'), manyLines, 'utf8');
  await writeFile(
    join(repoDir, 'README.md'),
    Array.from({ length: 300 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1}.\n`).join('\n'),
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  const scrollGeometry = (selector: string) =>
    browser.evaluate<{ client: number; scroll: number }>(`(() => {
      const el = document.querySelector('${selector}');
      return { client: el?.clientHeight ?? 0, scroll: el?.scrollHeight ?? 0 };
    })()`);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    // Session creation (fixture subprocess + handshake) can take seconds
    // under full-suite parallel load; wait for the route before driving
    // session-scoped panels instead of burning the click budget on it.
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });
    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('src')`));
    await browser.clickButtonByText('src', { rootSelector: '[data-ui="files-browser"]' });
    await browser.clickButtonByText('long.ts', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="code-preview-scroll"]') !== null`),
    );

    // The DisplayRenderer wrapper must not expand to the full content height.
    const code = await scrollGeometry('[data-ui="code-preview-scroll"]');
    assert.ok(code.scroll > code.client, 'code preview has overflow to scroll');
    assert.ok(code.client < 840, 'code preview scroller is constrained by the panel');

    await browser.evaluate(`document.querySelector('[data-ui="code-preview-scroll"]').scrollTop = 1000`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Number(document.querySelector('[data-ui="code-preview-scroll"] [data-line-number]')?.getAttribute('data-line-number')) > 1`,
        ),
      { label: 'scrolling moves the rendered line window' },
    );

    // Rendered Markdown uses a different scroller but the same wrapper.
    await browser.clickSelector('button[aria-label="Back to files"]');
    await browser.clickButtonByText('Root', { rootSelector: '[data-ui="files-browser"]' });
    await browser.clickButtonByText('README.md', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="files-markdown-rendered"]') !== null`),
    );
    const markdown = await scrollGeometry('[data-ui="files-markdown-rendered"]');
    assert.ok(markdown.scroll > markdown.client, 'rendered markdown has overflow to scroll');
    assert.ok(markdown.client < 840, 'rendered markdown scroller is constrained by the panel');

    // The Git diff viewer goes through the same DisplayTarget wrapper.
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="git"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="git-panel"]')?.textContent?.includes('app.ts') ?? false`,
      ),
    );
    await browser.clickButtonByText('app.ts', { rootSelector: '[data-ui="git-files-rail"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="git-diff-scroll"]') !== null`),
    );

    const diff = await scrollGeometry('[data-ui="git-diff-scroll"]');
    assert.ok(diff.scroll > diff.client, 'git diff has overflow to scroll');
    assert.ok(diff.client < 840, 'git diff scroller is constrained by the panel');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('parseGitPatches preserves enclosing hunk context and formatMiddlePath keeps parent directory', () => {
  const samplePatch = [
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -10,3 +10,4 @@ export function computeLayout(width: number) {',
    '   const min = 640;',
    '+  const compact = false;',
    '   return width >= min;',
  ].join('\n');
  const parsed = parseGitPatches(samplePatch);
  assert.equal(parsed[0]?.hunks[0]?.context, 'export function computeLayout(width: number) {');

  const shortened = formatMiddlePath(
    'packages/web/src/client/components/deeply-nested/inspector-panel.tsx',
    44,
  );
  assert.ok(shortened.startsWith('packages/…/'), `expected root prefix in "${shortened}"`);
  assert.ok(shortened.includes('deeply-nested/inspector-panel.tsx'), `expected parent dir in "${shortened}"`);
});

test('browser e2e: Files and Git panes are resizable on desktop, single-pane on mobile, and gutter-only for diff selection', async (t) => {
  const binary = await findChromiumBinary();
  if (binary === null) {
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-responsive-files-git-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await initRepoWithCommit(repoDir);
  await writeFile(
    join(repoDir, 'src/app.ts'),
    [
      'export function greet(name: string): string {',
      '  const prefix = "Hello";',
      '  return prefix + ", " + name + "!";',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    // Session creation (fixture subprocess + handshake) can take seconds
    // under full-suite parallel load; wait for the route before driving
    // session-scoped panels instead of burning the click budget on it.
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });

    // Desktop maximized inspector -> FilesPanel & GitPanel render internal resizable pane-separator.
    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="files-panel"]') !== null`),
    );
    await browser.clickSelector('button[aria-label="Expand panel"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="files-panel"] [data-ui="pane-separator"]') !== null`,
        ),
      { label: 'FilesPanel renders resizable separator when >= 640px' },
    );

    // Switch to Git changes -> renders resizable separator + gutter-only row selection.
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="git"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="git-panel"] [data-ui="pane-separator"]') !== null`,
        ),
      { label: 'GitPanel renders resizable separator when >= 640px' },
    );
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="git-panel-diff-row"]') !== null`),
    );

    // Clicking code text outside the gutter must NOT select the row.
    await browser.evaluate(`(() => {
      const row = document.querySelector('[data-ui="git-panel-diff-row"]');
      const spans = row?.querySelectorAll('span');
      const codeSpan = spans?.[spans.length - 1];
      codeSpan?.click();
    })()`);
    const selectedAfterTextClick = await browser.evaluate<number>(
      `document.querySelectorAll('[data-ui="git-panel-diff-row"][data-selected="true"]').length`,
    );
    assert.equal(selectedAfterTextClick, 0);

    // Clicking the gutter line number DOES select the row.
    await browser.evaluate(`document.querySelector('[data-ui="git-diff-line-num"]')?.click()`);
    await browser.waitFor(
      async () =>
        (await browser.evaluate<number>(
          `document.querySelectorAll('[data-ui="git-panel-diff-row"][data-selected="true"]').length`,
        )) === 1,
      { label: 'Gutter click selects diff row' },
    );

    // Portrait 430x932 mobile must never enter 2-column split mode.
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 430,
      height: 932,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="git-panel"]') !== null || document.querySelector('button[aria-label="Show inspector"]') !== null`,
      ),
    );
    if (
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="inspector-switcher"]') === null && document.querySelector('[data-ui="inspector-tab"][data-panel-id="files"]') === null`,
      )
    ) {
      await browser.clickSelector('button[aria-label="Show inspector"]');
    }
    if (
      await browser.evaluate<boolean>(`document.querySelector('[data-ui="inspector-switcher"]') !== null`)
    ) {
      await browser.clickSelector('[data-ui="inspector-switcher"]');
    }
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="files-panel"]') !== null`),
    );
    const mobileFilesSplit = await browser.evaluate<boolean>(
      `document.querySelector('[data-ui="files-browser"]') !== null && document.querySelector('[data-ui="files-preview"]') !== null`,
    );
    assert.equal(mobileFilesSplit, false, '430px mobile must stay single-pane');

    // Short landscape 667x375 mobile must also stay single-pane.
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 667,
      height: 375,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="files-panel"]') !== null`),
    );
    const landscapeFilesSplit = await browser.evaluate<boolean>(
      `document.querySelector('[data-ui="files-browser"]') !== null && document.querySelector('[data-ui="files-preview"]') !== null`,
    );
    assert.equal(landscapeFilesSplit, false, '667x375 landscape mobile must stay single-pane');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: markdown highlights and source selections share the same mention pill and dismiss with native selection', {
  timeout: 90_000,
}, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-selection-pill-'));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await initRepoWithCommit(repoDir);

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', repoDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.waitFor(() => browser.evaluate<boolean>(`location.pathname.startsWith('/session/')`), {
      label: 'session creation routes to the new conversation',
      timeoutMs: 60_000,
    });

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="files-browser"]'))`),
      { label: 'Files browser opens' },
    );
    await browser.clickButtonByText('README.md', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="files-markdown-rendered"] p'))`),
      { label: 'README.md renders as markdown' },
    );

    // Highlight rendered markdown prose and capture the shared pill styling.
    await browser.evaluate(`(() => {
      const p = document.querySelector('[data-ui="files-markdown-rendered"] p');
      if (!p) return;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Boolean(document.querySelector('[data-ui="selection-mention-pill"] [data-slot="selection-mention-pill"]')) ||
           Boolean(document.querySelector('[data-slot="selection-mention-pill"] [data-ui="selection-mention"]'))`,
        ),
      { label: 'Markdown highlight shows the shared mention pill' },
    );
    const markdownPill = await browser.evaluate<{ className: string; hasClear: boolean }>(`(() => {
      const pill = document.querySelector('[data-ui="selection-mention-pill"]');
      const clear = pill?.querySelector('button[aria-label="Dismiss selection mention"]');
      return { className: pill instanceof HTMLElement ? pill.className : '', hasClear: clear !== null };
    })()`);
    assert.equal(markdownPill.hasClear, true, 'shared pill has the clear action');

    // Switch to Markdown source mode: same shared pill component must render there.
    await browser.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('[data-ui="files-preview"] [data-slot="segmented-control"] button')];
      const source = buttons.find((button) => (button.textContent ?? '').trim() === 'Source');
      source?.click();
    })()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`Boolean(document.querySelector('button[aria-label="Select line 3"]'))`),
      { label: 'Markdown Source mode renders CodePreview' },
    );

    const selectSourceText = `(() => {
      const row = document.querySelector('[data-line-number="3"]');
      if (!row) return false;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let node = null;
      while (walker.nextNode()) {
        if ((walker.currentNode.textContent ?? '').includes('Initial readme.')) {
          node = walker.currentNode;
          break;
        }
      }
      if (!node) return false;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, Math.min(14, (node.textContent ?? '').length));
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return true;
    })()`;
    assert.equal(await browser.evaluate<boolean>(selectSourceText), true);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-mention-pill"]'))`),
      { label: 'Native source highlight shows the shared mention pill' },
    );
    const sourcePill = await browser.evaluate<{ slot: string; className: string }>(`(() => {
      const pill = document.querySelector('[data-ui="code-mention-pill"]');
      return {
        slot: pill?.getAttribute('data-slot') ?? '',
        className: pill instanceof HTMLElement ? pill.className : '',
      };
    })()`);
    assert.equal(sourcePill.slot, 'selection-mention-pill');
    assert.equal(
      sourcePill.className,
      markdownPill.className,
      'markdown and source use the same pill styling',
    );
    // Let the row/gutter color transition settle before comparing computed backgrounds.
    await new Promise((r) => setTimeout(r, 220));
    const gutterHighlight = await browser.evaluate<{
      selected: string | null;
      rowBackground: string;
      gutterBackground: string;
    }>(`(() => {
      const row = document.querySelector('[data-line-number="3"]');
      const gutter = document.querySelector('button[aria-label="Select line 3"]');
      return {
        selected: gutter?.getAttribute('data-selected') ?? null,
        rowBackground: row instanceof HTMLElement ? getComputedStyle(row).backgroundColor : '',
        gutterBackground: gutter instanceof HTMLElement ? getComputedStyle(gutter).backgroundColor : '',
      };
    })()`);
    assert.equal(gutterHighlight.selected, 'true', 'selected line number marks itself as selected');
    assert.equal(
      gutterHighlight.gutterBackground,
      gutterHighlight.rowBackground,
      'selected gutter shares the selected row highlight',
    );

    // Clearing the native highlight must dismiss the source pill.
    await browser.evaluate(`(() => {
      const sel = document.getSelection();
      sel?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="code-mention-pill"]') === null`),
      { label: 'Collapsing native selection closes the source mention pill' },
    );

    // Mentioning while the native highlight is active must also close the pill.
    assert.equal(await browser.evaluate<boolean>(selectSourceText), true);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-mention-pill"]'))`),
      { label: 'Native source highlight reopens the mention pill' },
    );
    await browser.clickButtonByText('Mention', { rootSelector: '[data-ui="code-mention-pill"]' });
    await new Promise((r) => setTimeout(r, 120));
    const afterMention = await browser.evaluate<boolean>(`(() => {
      const pill = document.querySelector('[data-ui="code-mention-pill"]');
      const composer = document.querySelector('[data-ui="composer-input"]')?.textContent ?? '';
      return pill === null && composer.includes('README.md:3');
    })()`);
    assert.equal(afterMention, true, 'Mentioning from an active native highlight closes the pill');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
