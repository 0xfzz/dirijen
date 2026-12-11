/**
 * Middle-truncates a relative path so both the root prefix and immediate parent
 * directory remain visible when horizontal space is constrained.
 */
export function formatMiddlePath(path: string, maxLength = 44): string {
  if (path.length <= maxLength) return path;
  const parts = path.split('/');
  if (parts.length <= 2) {
    const half = Math.max(6, Math.floor((maxLength - 1) / 2));
    return `${path.slice(0, half)}…${path.slice(-half)}`;
  }
  const first = parts[0] ?? '';
  const tail = parts.slice(-2).join('/');
  const candidate = `${first}/…/${tail}`;
  if (candidate.length <= maxLength) return candidate;
  const keepTail = Math.max(12, maxLength - first.length - 3);
  return `${first}/…/${tail.slice(-keepTail)}`;
}
