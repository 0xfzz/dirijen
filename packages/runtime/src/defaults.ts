/** One bound for retained history, shared by the bus and the durable event log. */
export const DEFAULT_HISTORY_LIMIT = 20_000;

/** How many per-session transcript projectors `sessions.messages()` keeps cached. */
export const MAX_CACHED_PROJECTORS = 64;

/** Default cap on simultaneously open long-lived harness handles. */
export const DEFAULT_MAX_OPEN_HANDLES = 32;

/** Default idle lifetime of an open long-lived harness handle: 10 minutes. */
export const DEFAULT_IDLE_HANDLE_TTL_MS = 600_000;
