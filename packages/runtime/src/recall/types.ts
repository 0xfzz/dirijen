/**
 * Shared recall-runtime types.
 */
import type { RecallPreviewCandidate, RecallReference, RecallScope, Session } from '@dirijen/protocol';

export interface GatheredReference {
  reference: RecallReference;
  markdown: string;
  session: Session;
  candidate: RecallPreviewCandidate;
  explicit?: boolean;
}

export interface GatherResult {
  query: string;
  scope: RecallScope;
  references: GatheredReference[];
  totalTokens: number;
  redactionCount: number;
}
