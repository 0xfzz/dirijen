/**
 * Generic attachment workspace contract shared by the host, SDK, and plugins.
 *
 * Annotation-specific serialization stays inside each plugin; only the
 * attachment directory and path containment rules live here.
 */
export const ATTACHMENT_WORKSPACE_DIR = '.ansambel/attachments';

const ATTACHMENT_WORKSPACE_PREFIX = `${ATTACHMENT_WORKSPACE_DIR}/`;

/**
 * Normalize a workspace-relative attachment path, returning `null` for wrong
 * prefixes, absolute paths, empty names, or `.`/`..` path segments.
 */
export function normalizeWorkspaceAttachmentPath(path: string): string | null {
  const normalized = path.trim().replace(/\\/g, '/');
  if (!normalized.startsWith(ATTACHMENT_WORKSPACE_PREFIX)) return null;
  const remainder = normalized.slice(ATTACHMENT_WORKSPACE_PREFIX.length);
  if (remainder === '') return null;
  const segments = remainder.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return normalized;
}

export function isWorkspaceAttachmentPath(path: string): boolean {
  return normalizeWorkspaceAttachmentPath(path) !== null;
}
