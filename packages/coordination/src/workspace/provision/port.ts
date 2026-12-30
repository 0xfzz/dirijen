/**
 * One `PORT` per live lease: the lowest `base + n * step` (n from 1) that no other
 * lease holds. `base` itself is left to the source checkout.
 */
import { CoordError } from '../../types.ts';
import { MAX_PORT } from './worktree-config.ts';

export function allocatePort(base: number, step: number, taken: ReadonlySet<number>): number {
  for (let port = base + step; port <= MAX_PORT; port += step) {
    if (!taken.has(port)) return port;
  }
  throw new CoordError('CAP_EXCEEDED', `no free port above ${base} in steps of ${step}`);
}
