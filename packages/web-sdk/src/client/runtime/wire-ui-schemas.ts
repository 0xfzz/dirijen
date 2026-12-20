import * as v from 'valibot';

const str = v.string();
const num = v.number();
const boolean = v.boolean();
const strArray = v.array(str);

export const subworkspaceSchema = v.object({
  cwd: str,
  name: str,
  kind: v.picklist(['folder', 'worktree']),
  repoRoot: v.exactOptional(str),
  branch: v.exactOptional(str),
  detached: v.exactOptional(boolean),
  isMainWorktree: v.exactOptional(boolean),
});

export const paneLayoutNodeSchema: v.GenericSchema<unknown, unknown> = v.lazy(() =>
  v.variant('type', [
    v.object({
      type: v.literal('slot'),
      id: str,
      slotIndex: num,
      defaultSize: v.exactOptional(num),
      minSize: v.exactOptional(num),
    }),
    v.object({
      type: v.literal('split'),
      id: str,
      orientation: v.picklist(['horizontal', 'vertical']),
      defaultSize: v.exactOptional(num),
      minSize: v.exactOptional(num),
      children: v.array(paneLayoutNodeSchema),
    }),
  ]),
);

export const paneSchema = v.object({
  id: str,
  name: str,
  sessionIds: strArray,
  createdAt: num,
  settings: v.exactOptional(
    v.object({
      template: v.exactOptional(str),
      slots: v.exactOptional(v.array(v.nullable(str))),
      sizes: v.exactOptional(v.record(str, num)),
      maximizedSessionId: v.exactOptional(str),
    }),
  ),
});

export const workspaceSchema = v.object({
  id: str,
  name: str,
  createdAt: num,
  panes: v.exactOptional(v.array(paneSchema)),
});

export const fsDirEntrySchema = v.object({
  name: str,
  path: str,
  isGitRepo: boolean,
  isWorktree: boolean,
});

export const fsDirsResponseSchema = v.object({
  path: str,
  parent: v.nullable(str),
  home: str,
  entries: v.array(fsDirEntrySchema),
});

export const fsFileEntrySchema = v.object({
  name: str,
  relPath: str,
  mentionPath: str,
  fullPath: str,
  kind: v.exactOptional(v.picklist(['file', 'directory'])),
  rootLabel: v.exactOptional(str),
});

export const fsFilesResponseSchema = v.object({
  root: str,
  query: str,
  files: v.array(fsFileEntrySchema),
  truncated: boolean,
});

export const uploadedAttachmentSchema = v.object({
  id: str,
  name: str,
  mediaType: str,
  size: num,
  uri: str,
  previewUrl: str,
  workspacePath: v.exactOptional(str),
});

export const authStatusResponseSchema = v.object({
  authEnabled: boolean,
  authenticated: boolean,
  expiresAt: v.exactOptional(num),
});

export const authTokenResponseSchema = v.object({
  accessToken: str,
  expiresAt: num,
  expiresInSeconds: num,
});
