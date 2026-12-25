/**
 * Generic attachment workspace contract shared by the host, SDK, and plugins.
 *
 * Annotation-specific serialization stays inside each plugin; only the
 * attachment directory, path containment rules, and host URL/id conventions
 * live here so plugins never duplicate the wire format.
 */
import { WORKSPACE_DIR_NAME } from '@dirijen/platform/config';

export const ATTACHMENT_WORKSPACE_DIR = `${WORKSPACE_DIR_NAME}/attachments`;

const ATTACHMENT_WORKSPACE_PREFIX = `${ATTACHMENT_WORKSPACE_DIR}/`;

/** Host-issued attachment id shape (`att_<hex-or-dash>`). */
export const ATTACHMENT_ID_PATTERN = /^att_[a-f0-9-]+$/i;

/** Route prefix the host mounts attachment previews on. */
export const ATTACHMENT_PREVIEW_ROUTE = '/api/attachments';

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

/** True when `value` matches the host's attachment id shape. */
export function isAttachmentId(value: string): boolean {
  return ATTACHMENT_ID_PATTERN.test(value);
}

/** Normalize a raw attachment id, returning `undefined` when invalid. */
export function normalizeAttachmentId(raw: string): string | undefined {
  const trimmed = raw.trim();
  return isAttachmentId(trimmed) ? trimmed : undefined;
}

/** Build the host preview URL for a validated attachment id. */
export function attachmentPreviewUrl(attachmentId: string): string {
  return `${ATTACHMENT_PREVIEW_ROUTE}/${attachmentId}`;
}
