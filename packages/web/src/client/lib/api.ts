/**
 * The typed browser client for interface C.
 *
 * The browser speaks **interface C**, never core (PLAN §5). Every method here is
 * a thin, typed wrapper over one wire route — it does no transformation, because
 * transformation would be a second place for the protocol to live.
 *
 * The types all come from `src/shared/api.ts`, which derives them from core's own
 * `Dirijen` contract. `@dirijen/core` appears nowhere in this file, and the whole
 * shared module is `import type` only, so the browser bundle contains **zero core
 * code** — the boundary is enforced at build time, not by discipline.
 *
 * Implementations live in focused transport (`http-transport.ts`) and domain
 * port modules under `src/client/lib/api/` so consumers can depend strictly on
 * the minimal API port they need.
 */
export * from './api/index.ts';
