/**
 * Frame scheduler feature detection without raw `window`/`requestAnimationFrame`
 * identifier gates; falls back to a synchronous callback in non-browser realms.
 */

type FrameCallback = (time: number) => void;
type FrameScheduler = (callback: FrameCallback) => number;

function frameScheduler(owner: object): FrameScheduler | undefined {
  const candidate: unknown = Reflect.get(owner, 'requestAnimationFrame');
  if (typeof candidate !== 'function') return undefined;
  return candidate as FrameScheduler;
}

export function scheduleFrame(callback: () => void): void {
  const root = frameScheduler(globalThis);
  if (root !== undefined) {
    root((time) => {
      void time;
      callback();
    });
    return;
  }
  const nested: unknown = Reflect.get(globalThis, 'window');
  if (typeof nested === 'object' && nested !== null) {
    const windowScheduler = frameScheduler(nested);
    if (windowScheduler !== undefined) {
      windowScheduler((time) => {
        void time;
        callback();
      });
      return;
    }
  }
  callback();
}
