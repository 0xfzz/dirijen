/**
 * Dependency-free path joining for pure harness helpers.
 *
 * Keeps pure decision modules free of `node:path` while preserving the common
 * POSIX/Windows separator behavior the helpers relied on.
 */
export function joinPath(...parts: readonly string[]): string {
  const segments = parts.filter((part) => part.length > 0);
  if (segments.length === 0) return '.';
  const first = segments[0] as string;
  const sep = first.includes('\\') && !first.includes('/') ? '\\' : '/';
  let out = first;
  for (let i = 1; i < segments.length; i += 1) {
    const part = segments[i] as string;
    const trimmed = sep === '/' ? part.replace(/^\/+/, '') : part.replace(/^[\\/]+/, '');
    if (trimmed.length === 0) continue;
    if (out.length === 0) out = trimmed;
    else if (out.endsWith('/') || out.endsWith('\\')) out += trimmed;
    else out += `${sep}${trimmed}`;
  }
  return out;
}
