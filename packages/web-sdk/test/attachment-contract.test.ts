import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTACHMENT_WORKSPACE_DIR,
  isWorkspaceAttachmentPath,
  normalizeWorkspaceAttachmentPath,
} from '../src/contracts/attachments.ts';

test('attachment workspace path contract accepts only contained relative paths', () => {
  assert.equal(ATTACHMENT_WORKSPACE_DIR, '.ansambel/attachments');
  assert.equal(
    normalizeWorkspaceAttachmentPath(' .ansambel/attachments/att_123-shot.png '),
    '.ansambel/attachments/att_123-shot.png',
  );
  assert.equal(
    normalizeWorkspaceAttachmentPath('.ansambel\\attachments\\att_123-shot.png'),
    '.ansambel/attachments/att_123-shot.png',
  );
  assert.equal(isWorkspaceAttachmentPath('.ansambel/attachments/att_123-shot.png'), true);

  for (const bad of [
    '',
    '   ',
    '.ansambel/attachments/',
    '.ansambel/other/file.png',
    '/workspace/.ansambel/attachments/file.png',
    '.ansambel/attachments/../secret.txt',
    '.ansambel/attachments/sub/../../secret.txt',
    '.ansambel/attachments/./file.png',
    '.ansambel/attachments/file.png/..',
    'data:text/plain;base64,aGk=',
    'file:///workspace/.ansambel/attachments/file.png',
  ]) {
    assert.equal(normalizeWorkspaceAttachmentPath(bad), null, `rejects ${JSON.stringify(bad)}`);
    assert.equal(isWorkspaceAttachmentPath(bad), false, `reports invalid ${JSON.stringify(bad)}`);
  }
});
