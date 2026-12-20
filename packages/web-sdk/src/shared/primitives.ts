/**
 * Small, dependency-free primitives shared by the host, browser runtime, and
 * plugins. Kept browser-safe so they can cross every boundary without pulling
 * in node built-ins.
 */

export { sleep } from '@dirijen/platform/sleep';
export { isRecord } from '@dirijen/protocol';

/** Clamp into `[min, max]`; non-finite values settle at `min`. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Title-case a machine identifier (`foo_bar-baz` → `Foo Bar Baz`). */
export function formatIdentifierLabel(id: string): string {
  return id
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
