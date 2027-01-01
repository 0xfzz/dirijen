/**
 * Central client configuration constants shared by the HTTP transport, viewport
 * hooks, shell layout, web settings views, and UI components.
 *
 * Values live here so timeouts, retry policy, viewport thresholds, layout
 * bounds, polling/recall/compaction limits, and UI animation timings can be
 * tuned in one place without changing behavior.
 */

/** Default per-request deadline (ms) for JSON calls. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** Default per-request deadline (ms) for uploads. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;

export const DEFAULT_AUTH_PATH_PREFIX = '/api/auth/';
export const DEFAULT_AUTH_REFRESH_PATH = '/api/auth/refresh';

/** Refresh proactively this many ms before declared expiry. */
export const DEFAULT_PROACTIVE_REFRESH_SKEW_MS = 30_000;

/** First SSE reconnect delay in ms. */
export const DEFAULT_SSE_BASE_DELAY_MS = 250;

/** Upper bound for SSE reconnect delay in ms. */
export const DEFAULT_SSE_MAX_BACKOFF_MS = 10_000;

/** Maximum exponent applied to the SSE reconnect base delay. */
export const DEFAULT_SSE_MAX_ATTEMPT_EXPONENT = 6;

/** Width at or below which both docked panels become overlay drawers (CSS max-width 1023px; `--breakpoint-compact` is 1024px). */
export const COMPACT_VIEWPORT_WIDTH = 1023;

/** Narrowest width at which a mouse/trackpad window keeps the sidebar docked (`medium-docked` shell mode). */
export const SHELL_DOCKED_SIDEBAR_MIN_WIDTH = 1024;

/** Width at or above which tablet/desktop composer behaviors activate (JS-only layout threshold). */
export const TABLET_VIEWPORT_WIDTH = 768;

/** Width at or above which wide layout refinements activate (matches `--breakpoint-wide`). */
export const WIDE_VIEWPORT_WIDTH = 900;

/** Minimum width where the docked sidebar and wide inspector can coexist without crowding the thread. */
export const SPLIT_PANEL_VIEWPORT_WIDTH = 1200;

/** Width at or above which inspector split views show rail and preview side by side (Files, Git, coordination run). */
export const INSPECTOR_SPLIT_MIN_WIDTH = 640;

/** Width at or above which the coordination run shows its six-column table instead of roster rows. */
export const COORDINATION_TABLE_MIN_WIDTH = 960;

/** Polling interval for git status/history refresh in ms. */
export const GIT_PANEL_POLL_INTERVAL_MS = 30_000;

/** Polling interval for service-worker update checks in ms. */
export const PWA_UPDATE_INTERVAL_MS = 60_000;

/** Default recall context token budget. */
export const RECALL_DEFAULT_MAX_TOKENS = 1_200;

/** Lowest selectable recall context token budget. */
export const RECALL_MIN_MAX_TOKENS = 120;

/** Preset recall context token budgets offered in Settings. */
export const RECALL_TOKEN_BUDGETS = [600, 1_200, 2_400, 4_000] as const;

/** Token cap for the "Recover original details" view under a compaction block. */
export const COMPACTION_RECOVERY_MAX_TOKENS = 700;

/** Wide-screen shell split panel identifiers. */
export const SHELL_LAYOUT_PANEL_IDS = {
  sessions: 'sessions',
  main: 'main',
  detail: 'detail',
} as const;

/** Default shell split percentages for the optional side panels. */
// FigCraft desktop split at 1440px: sidebar 248px, inspector 340.5px (percent of a 1440px group).
export const SHELL_LAYOUT_DEFAULT_SIZES = { sessions: 17.2, detail: 23.7 } as const;

/** Shell split bounds in percentage of group width, shared by persisted/keyboard sizing. */
export const SHELL_LAYOUT_BOUNDS = {
  sessions: { min: 14, max: 34 },
  detail: { min: 20, max: 72 },
  main: { min: 20 },
} as const;

/** Hard pixel floors keep docked controls and transcript text usable on narrow desktop windows. */
export const SHELL_LAYOUT_MIN_SIZES_PX = { sessions: 240, detail: 320, main: 440 } as const;

/** A short landscape window (a phone turned sideways) is compact regardless of width (matches CSS max-height). */
export const SHORT_LANDSCAPE_HEIGHT = 500;

/** Default minimum width for the two-pane container split threshold. */
export const DEFAULT_CONTAINER_SPLIT_MIN_WIDTH = 560;

export const DEFAULT_KEYBOARD_MAX_HEIGHT = 500;
export const DEFAULT_KEYBOARD_MIN_COLLAPSE_DELTA = 160;
export const KEYBOARD_BASELINE_SLOP = 40;
export const VISUAL_VIEWPORT_MIN_HEIGHT = 240;
export const DEFAULT_VISUAL_VIEWPORT_HEIGHT = 900;

export { COPY_FEEDBACK_MS, MOTION_MAX_SEEN_KEYS } from '../../shared/ui-timing.ts';

/** Delay before an animated disclosure unmounts its collapsed subtree in ms. */
export const COLLAPSIBLE_UNMOUNT_MS = 200;

/** Typeahead reset window inside the custom Select listbox in ms. */
export const SELECT_TYPEAHEAD_TIMEOUT_MS = 500;

/** Option count above which Select shows a search field by default. */
export const SELECT_SEARCH_AUTO_THRESHOLD = 6;

/** Auto-dismiss delay for transient toasts in ms. */
export const TOAST_AUTO_DISMISS_MS = 4_000;

/** Maximum number of stacked toasts visible at once. */
export const MAX_VISIBLE_TOASTS = 2;
