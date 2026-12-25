/**
 * Display formatting helpers for paths, relative timestamps, byte sizes, and clipboard copies.
 */

export { formatIdentifierLabel } from '../../shared/primitives.ts';

/** Uppercase the first character of a non-empty label. */
export function capitalize(value: string): string {
  return value === '' ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

export function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}

/** Show at most the last two segments of a path so headers and lists stay calm. */
export function shortPath(cwd: string, segments = 2): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= segments) return cwd;
  return `…/${parts.slice(-segments).join('/')}`;
}

export function formatRelativeTime(timestamp: number | undefined, now = Date.now()): string {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  const diffMs = Math.max(0, now - timestamp);
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 45) return 'now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function deriveTitleFromText(text: string, maxLen = 56): string | null {
  const cleaned = text.trim();
  if (cleaned === '') return null;
  const firstLine =
    cleaned
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? '';
  if (firstLine === '') return null;
  return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen - 1)}…` : firstLine;
}

/**
 * Human-readable byte size. `empty` is the label for missing/invalid sizes;
 * `preciseKb` keeps the one-decimal KB form used by file previews instead of
 * whole KB (which attachment strips prefer).
 */
export function formatFileSize(
  bytes: number | undefined,
  opts: { readonly empty?: string; readonly preciseKb?: boolean } = {},
): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return opts.empty ?? null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return opts.preciseKb ? `${(bytes / 1024).toFixed(1)} KB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
