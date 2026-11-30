/**
 * Display formatting helpers for paths, relative timestamps, and clipboard copies.
 */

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

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
