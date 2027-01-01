/**
 * DIRECT — exercises `packages/coordination/src/broker/run-access.ts`
 * (`runReadGate`, `assertReadableRun`) against a store stub holding one run.
 *
 * State: `caller` (`person|chat|seatless_coordinator|participant`), `tie` (how
 * the run relates to the caller: `own|origin|opened|seat|none|other_chat`),
 * `verdict` (`unread|allowed|refused`).
 * Actions: `arrange`, `read`.
 * Bounds: one run, one caller, fixed synthetic ids.
 * Properties: a person reads any run; an agent reads its own; only a chat's
 * coordinator is widened to runs it started, opened or sits in; another chat's
 * run is always refused to agents; a refusal is `UNAUTHORISED` with a next step.
 * Exclusions: the SQLite store, broker dispatch wiring, run listing limits.
 * @covers packages/coordination/src/broker/run-access.ts
 */
import { assertReadableRun } from '../src/broker/run-access.ts';
import type { CoordService } from '../src/service.ts';
import type { CoordRun, LeaseClaims, Participant, ParticipantId } from '../src/types.ts';

type Caller = 'person' | 'chat' | 'seatless_coordinator' | 'participant';
type Tie = 'own' | 'origin' | 'opened' | 'seat' | 'none' | 'other_chat';
type Verdict = 'unread' | 'allowed' | 'refused';

let caller: Caller = 'chat';
let tie: Tie = 'none';
let verdict: Verdict = 'unread';
let refusalExplained = true;

const OWN = 'p_own' as ParticipantId;
const TARGET = 'p_target' as ParticipantId;

const runId = (): ParticipantId => (tie === 'own' ? OWN : TARGET);

const sessionOf = (who: Caller): string | null => (who === 'seatless_coordinator' ? null : 'ses_me');

const claimsFor = (who: Caller): LeaseClaims =>
  ({
    subjectId: OWN,
    rootId: OWN,
    kind: who === 'participant' ? 'participant' : 'coordinator',
    scopes: who === 'person' ? ['journal-read', 'catalog-write'] : ['journal-read'],
  }) as unknown as LeaseClaims;

const run = (): CoordRun =>
  ({
    id: runId(),
    originSessionId: tie === 'origin' ? 'ses_me' : tie === 'other_chat' ? 'ses_other' : null,
    ...(tie === 'opened' ? { creatorSessionId: 'ses_me' } : {}),
    ...(tie === 'other_chat' ? { creatorSessionId: 'ses_other' } : {}),
  }) as unknown as CoordRun;

const service = (): CoordService =>
  ({
    store: {
      getRun: () => run(),
      getParticipant: () => ({ sessionId: sessionOf(caller) }) as unknown as Participant,
      listParticipants: () =>
        (tie === 'seat' ? [{ sessionId: 'ses_me', rootId: TARGET }] : []) as unknown as Participant[],
    },
  }) as unknown as CoordService;

export const arrange = (who: Caller, how: Tie) => {
  caller = who;
  tie = how;
  verdict = 'unread';
  refusalExplained = true;
};

export const read = () => {
  try {
    assertReadableRun(service(), claimsFor(caller), runId());
    verdict = 'allowed';
  } catch (error) {
    const { code, nextStep } = error as { code?: string; nextStep?: string };
    verdict = 'refused';
    refusalExplained = code === 'UNAUTHORISED' && nextStep !== undefined && nextStep !== '';
  }
};

/** What the access rule says, stated without the implementation. */
const mayRead = (): boolean => {
  if (caller === 'person') return true;
  if (tie === 'own') return true;
  return caller === 'chat' && (tie === 'origin' || tie === 'opened' || tie === 'seat');
};

export const verdictMatchesRule = () => verdict === 'unread' || (verdict === 'allowed') === mayRead();

export const otherChatsRunStaysClosedToAgents = () =>
  caller === 'person' || tie !== 'other_chat' || verdict !== 'allowed';

export const refusalsSayWhatToDo = () => refusalExplained;
