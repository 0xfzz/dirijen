/**
 * DIRECT — exercises `packages/runtime/src/defaults.ts` package-wide default
 * bounds consumed by the bus, projector cache, handle pool, and durable log.
 *
 * State: `selectedBound` selects one of the four documented limits.
 * Bounds: 4 bound selectors.
 * Properties: each documented default value is exact; every default is a
 * positive integer; selecting a bound reports the same value the property
 * checks.
 * Exclusions: runtime wiring that reads each default (modeled in the owning
 * subsystem specs).
 * @covers packages/runtime/src/defaults.ts
 */
import {
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_IDLE_HANDLE_TTL_MS,
  DEFAULT_MAX_OPEN_HANDLES,
  MAX_CACHED_PROJECTORS,
} from '../src/defaults.ts';

type BoundKind = 'history' | 'projectors' | 'handles' | 'ttl';

let selectedBound: BoundKind = 'history';

export const chooseBound = (next: BoundKind) => {
  selectedBound = next;
};

export const defaultBoundsMatchDocumentedContract = () =>
  DEFAULT_HISTORY_LIMIT === 20_000 &&
  MAX_CACHED_PROJECTORS === 64 &&
  DEFAULT_MAX_OPEN_HANDLES === 32 &&
  DEFAULT_IDLE_HANDLE_TTL_MS === 600_000;

export const defaultBoundsStayPositiveAndFinite = () =>
  Number.isInteger(DEFAULT_HISTORY_LIMIT) &&
  DEFAULT_HISTORY_LIMIT > 0 &&
  Number.isInteger(MAX_CACHED_PROJECTORS) &&
  MAX_CACHED_PROJECTORS > 0 &&
  Number.isInteger(DEFAULT_MAX_OPEN_HANDLES) &&
  DEFAULT_MAX_OPEN_HANDLES > 0 &&
  Number.isInteger(DEFAULT_IDLE_HANDLE_TTL_MS) &&
  DEFAULT_IDLE_HANDLE_TTL_MS > 0;

export const selectedBoundMatchesLiveConstant = () => {
  if (selectedBound === 'history') return DEFAULT_HISTORY_LIMIT === 20_000;
  if (selectedBound === 'projectors') return MAX_CACHED_PROJECTORS === 64;
  if (selectedBound === 'handles') return DEFAULT_MAX_OPEN_HANDLES === 32;
  return DEFAULT_IDLE_HANDLE_TTL_MS === 600_000;
};
