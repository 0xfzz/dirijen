/**
 * Contract names `src/shared/api.ts` does not re-export, derived from what it
 * does export.
 *
 * The shared schema is types-only and intentionally narrow: it re-exports the
 * core names the wire uses and derives the rest from `Dirijen`. `AttentionKind`,
 * `AttentionOption`, `Question` and `AttentionOutcomeType` are not among its
 * re-exports, and re-declaring them here would be a second copy of a core shape —
 * exactly what the shared module exists to prevent. So they are *recovered* from
 * `AttentionRequest`/`AttentionOutcome`, and stay in step by construction.
 */
import type { AttentionOutcome, AttentionRequest } from '../../shared/api.ts';

export type AttentionKind = AttentionRequest['kind'];
export type AttentionOption = NonNullable<AttentionRequest['options']>[number];
export type Question = NonNullable<AttentionRequest['questions']>[number];
export type AttentionOutcomeType = AttentionOutcome['type'];
export type AttentionOptionKind = AttentionOption['kind'];
