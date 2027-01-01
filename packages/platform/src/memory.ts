/**
 * Give memory back after a burst of allocation, such as loading at start or
 * reading a long transcript. A no-op where the runtime offers no control.
 */
export function releaseMemory(): void {
  const runtime = (globalThis as { Bun?: { gc?(force: boolean): void; shrink?(): void } }).Bun;
  runtime?.gc?.(true);
  runtime?.shrink?.();
}
