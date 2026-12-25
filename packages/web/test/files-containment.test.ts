import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import { createAttachmentStore } from '../src/server/files/attachments.ts';
import {
  isPathInside,
  resolveWithinAnyRoot,
  resolveWithinRoot,
  sanitizeRelPath,
} from '../src/server/files/files-policy.ts';

test('session file path containment uses platform-safe relative resolution for POSIX and Windows shapes', () => {
  assert.equal(resolveWithinRoot('/workspace/root', 'src/app.ts'), '/workspace/root/src/app.ts');
  assert.equal(resolveWithinRoot('/workspace/root', ''), '/workspace/root');
  assert.equal(resolveWithinRoot('/workspace/root', '../escape'), null);
  assert.equal(resolveWithinRoot('/workspace/root', '/etc/passwd'), null);
  assert.equal(resolveWithinRoot('/workspace/root', '..'), null);

  assert.equal(
    resolveWithinRoot('C:\\workspace\\root', 'src/app.ts', win32),
    'C:\\workspace\\root\\src\\app.ts',
  );
  assert.equal(resolveWithinRoot('C:\\workspace\\root', '', win32), 'C:\\workspace\\root');
  assert.equal(resolveWithinRoot('C:\\workspace\\root', '../escape', win32), null);
  assert.equal(resolveWithinRoot('C:\\workspace\\root', '..\\escape', win32), null);
  assert.equal(resolveWithinRoot('C:\\workspace\\root', 'D:/other', win32), null);
  assert.equal(resolveWithinRoot('C:\\workspace\\root', 'C:/Windows', win32), null);

  assert.equal(isPathInside('/workspace/root', '/workspace/root'), true);
  assert.equal(isPathInside('/workspace/root', '/workspace/root/src/app.ts'), true);
  assert.equal(isPathInside('/workspace/root', '/workspace/root2/app.ts'), false);
  assert.equal(isPathInside('/workspace/root', '/workspace'), false);

  assert.equal(isPathInside('C:\\workspace\\root', 'C:\\workspace\\root', win32), true);
  assert.equal(isPathInside('C:\\workspace\\root', 'C:\\workspace\\root\\src\\app.ts', win32), true);
  assert.equal(isPathInside('C:\\workspace\\root', 'C:\\workspace\\root2\\app.ts', win32), false);
  assert.equal(isPathInside('C:\\workspace\\root', 'D:\\secret.txt', win32), false);
  assert.equal(isPathInside('C:\\', 'C:\\secret.txt', win32), true);

  assert.equal(sanitizeRelPath('a\\..\\b').ok, false);
  assert.equal(sanitizeRelPath('C:\\Windows\\system.ini').ok, false);
});

test('explicit allowed-root containment accepts configured roots and rejects suffix lookalikes', () => {
  const posixRoots = ['/work/state/attachments', '/work/project/.ansambel/attachments'];
  assert.equal(
    resolveWithinAnyRoot(posixRoots, '/work/state/attachments/att_1-a.png'),
    '/work/state/attachments/att_1-a.png',
  );
  assert.equal(
    resolveWithinAnyRoot(posixRoots, '/work/project/.ansambel/attachments/att_1-a.png'),
    '/work/project/.ansambel/attachments/att_1-a.png',
  );
  assert.equal(resolveWithinAnyRoot(posixRoots, '/tmp/x/.ansambel/attachments/att_1.png'), null);
  assert.equal(resolveWithinAnyRoot(posixRoots, '/work/state/attachments2/a.png'), null);
  assert.equal(resolveWithinAnyRoot(posixRoots, '/work/state/attachments/../secret.txt'), null);

  const windowsRoots = ['C:\\work\\state\\attachments', 'C:\\work\\project\\.ansambel\\attachments'];
  assert.equal(
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments\\att_1-a.png', win32),
    'C:\\work\\state\\attachments\\att_1-a.png',
  );
  assert.equal(
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\project\\.ansambel\\attachments\\att_1-a.png', win32),
    'C:\\work\\project\\.ansambel\\attachments\\att_1-a.png',
  );
  assert.equal(resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments2\\a.png', win32), null);
  assert.equal(
    resolveWithinAnyRoot(windowsRoots, 'D:\\temp\\.ansambel\\attachments\\att_1.png', win32),
    null,
  );
  assert.equal(
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments\\..\\secret.txt', win32),
    null,
  );
});

test('attachment store rejects suffix-lookalike paths and keeps staged workspace roots contained', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-attachment-containment-'));
  try {
    const stateDir = join(dir, 'state');
    const outsideRoot = join(dir, 'outside-project');
    const outsideAttachment = join(outsideRoot, '.ansambel', 'attachments', 'att_escape.txt');
    await mkdir(join(stateDir, 'attachments'), { recursive: true });
    await mkdir(join(outsideRoot, '.ansambel', 'attachments'), { recursive: true });
    await writeFile(outsideAttachment, 'escaped');
    await writeFile(
      join(stateDir, 'attachments', 'index.json'),
      JSON.stringify([
        {
          id: 'att_00000000-0000-4000-8000-000000000001',
          name: 'escape.txt',
          mediaType: 'text/plain',
          size: 7,
          filePath: outsideAttachment,
          createdAt: 1,
        },
      ]),
    );

    let stagedId = '';
    const store = await createAttachmentStore(stateDir);
    try {
      await assert.rejects(
        () => store.read('att_00000000-0000-4000-8000-000000000001'),
        /escapes storage root/,
      );
      await assert.rejects(
        () => store.resolvePromptInputs([{ id: 'att_00000000-0000-4000-8000-000000000001' }]),
        /escapes storage root/,
      );
      await assert.rejects(
        () => store.remove('att_00000000-0000-4000-8000-000000000001'),
        /escapes storage root/,
      );

      const projectDir = join(dir, 'project');
      const staged = await store.stage({
        data: new TextEncoder().encode('hello'),
        name: 'note.txt',
        mediaType: 'text/plain',
        cwd: projectDir,
      });
      stagedId = staged.id;
      assert.equal(staged.workspacePath, `.ansambel/attachments/${staged.id}-note.txt`);
      const read = await store.read(staged.id);
      assert.equal(new TextDecoder().decode(read.bytes), 'hello');
    } finally {
      await store.dispose();
    }

    const reopened = await createAttachmentStore(stateDir);
    try {
      const read = await reopened.read(stagedId);
      assert.equal(new TextDecoder().decode(read.bytes), 'hello');
    } finally {
      await reopened.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
