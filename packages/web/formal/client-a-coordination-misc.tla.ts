/**
 * DIRECT — exercises `packages/web/src/client/coordination/message-text.ts`,
 * `coordination-target-errors.ts` (`summarizeMessageBody`, `classifyAnswer`,
 * `coordinationErrorCopy`).
 *
 * State: `lastCase` selects one of 4 misc-coordination scenarios; `caseHolds`
 * records the evaluated result.
 * Actions: `checkCoordinationMiscCase`.
 * Bounds: literal message bodies/answers/timestamps/participant fixtures, all
 * 16 known error codes.
 * Properties: `coordinationMiscCasesHold` — bodies collapse blank lines,
 * adjacent duplicates and whitespace, return undefined for empty bodies, and
 * join the remaining lines with `·` (or the later tail when it starts with the
 * first); answer classification returns approved for affirmative tokens,
 * denied for negative tokens and answered otherwise after trim/lowercasing;
 * every known coordination error code maps to a non-empty title/message and only the
 * documented fixes, while unknown codes/plain errors fall back to the
 * `Coordination error` title with the original message text.
 * Exclusions: React components, error-code server emitters, local
 * timezone rendering of clock strings (`formatClockTime` reads `Date` local
 * time, which TLA-ts rejects).
 */
import { classifyAnswer, summarizeMessageBody } from '../src/client/coordination/message-text.ts';
import { coordinationErrorCopy } from '../src/client/lib/coordination-target-errors.ts';

type CaseId = 'summarize_body' | 'classify_answer' | 'error_copy_known' | 'error_copy_unknown';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const knownCodes = [
  'TARGET_IN_OTHER_RUN',
  'COST_TIER_EXCEEDED',
  'CAP_EXCEEDED',
  'CATALOG_NO_MATCH',
  'MODEL_NOT_FOUND',
  'WORKTREE_UNAVAILABLE',
  'WORKTREE_CONFLICT',
  'VERSION_CONFLICT',
  'UNAUTHORISED',
  'LEASE_REVOKED',
  'MAX_DEPTH_EXCEEDED',
  'MODEL_REQUIRED',
  'MODEL_NOT_CATALOGED',
  'PARTICIPANT_NOT_FOUND',
  'MESSAGE_NOT_FOUND',
  'INVALID_STATE',
] as const;

const evaluate = (id: CaseId): boolean => {
  if (id === 'summarize_body') {
    return (
      summarizeMessageBody(undefined) === undefined &&
      summarizeMessageBody('   ') === undefined &&
      summarizeMessageBody('') === undefined &&
      summarizeMessageBody(' one ') === 'one' &&
      summarizeMessageBody('a\n\na') === 'a' &&
      summarizeMessageBody('first\nsecond\nthird') === 'first · second third' &&
      summarizeMessageBody('first\nfirst second\nsecond') === 'first second second' &&
      summarizeMessageBody('a\nb\na') === 'a · b a' &&
      summarizeMessageBody('a\r\nb') === 'a · b'
    );
  }
  if (id === 'classify_answer') {
    return (
      classifyAnswer('YES') === 'approved' &&
      classifyAnswer(' true ') === 'approved' &&
      classifyAnswer('ok') === 'approved' &&
      classifyAnswer('allowed') === 'approved' &&
      classifyAnswer('I approve') === 'approved' &&
      classifyAnswer('accepted') === 'approved' &&
      classifyAnswer('no') === 'denied' &&
      classifyAnswer('False') === 'denied' &&
      classifyAnswer('cancel') === 'denied' &&
      classifyAnswer('cancelled') === 'denied' &&
      classifyAnswer('deny') === 'denied' &&
      classifyAnswer('rejected') === 'denied' &&
      classifyAnswer('blocked') === 'denied' &&
      classifyAnswer('maybe') === 'answered' &&
      classifyAnswer('') === 'answered'
    );
  }
  if (id === 'error_copy_known') {
    const fixes = new Set(['open-catalog', 'retry']);
    for (const code of knownCodes) {
      const copy = coordinationErrorCopy({ code });
      if (copy.title.trim() === '' || copy.message.trim() === '') return false;
      if (copy.title === 'Coordination error') return false;
      if (copy.fix !== undefined && !fixes.has(copy.fix)) return false;
    }
    return (
      coordinationErrorCopy({ code: 'CAP_EXCEEDED' }).title === 'Run cap reached' &&
      coordinationErrorCopy({ code: 'COST_TIER_EXCEEDED' }).fix === 'open-catalog' &&
      coordinationErrorCopy({ code: 'VERSION_CONFLICT' }).fix === 'retry' &&
      coordinationErrorCopy({ code: 'INVALID_STATE' }).fix === 'retry' &&
      coordinationErrorCopy({ code: 'UNAUTHORISED' }).fix === undefined &&
      new Set(knownCodes.map((code) => coordinationErrorCopy({ code }).title)).size === knownCodes.length
    );
  }
  if (id === 'error_copy_unknown') {
    const plain = coordinationErrorCopy(new Error('boom'));
    const stringError = coordinationErrorCopy('plain text');
    const unknownCode = coordinationErrorCopy({ code: 'NEW_SERVER_CODE' });
    const missing = coordinationErrorCopy(undefined);
    const nonStringCode = coordinationErrorCopy({ code: 42, message: 'x' });
    return (
      plain.title === 'Coordination error' &&
      plain.message === 'boom' &&
      stringError.title === 'Coordination error' &&
      stringError.message === 'plain text' &&
      unknownCode.title === 'Coordination error' &&
      unknownCode.message.trim() !== '' &&
      missing.title === 'Coordination error' &&
      missing.message === 'Unknown error' &&
      nonStringCode.title === 'Coordination error' &&
      nonStringCode.fix === undefined
    );
  }
  return false;
};

export const checkCoordinationMiscCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const coordinationMiscCasesHold = () => lastCase === 'none' || caseHolds;
