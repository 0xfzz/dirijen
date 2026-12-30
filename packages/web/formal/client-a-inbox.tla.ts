/**
 * DIRECT — exercises `src/client/attention/inbox/{announce-model,inbox-model}.ts`
 * (`observeAsks`, `takeDue`, `selectWaiting`, `nextBlocked`).
 *
 * State: the life of three asks (`unborn` -> `pending` -> `settled`), whether
 * the first list has loaded, which keys the announcer has seen and holds as
 * fresh, how often each ask was announced, and the agent on screen.
 * Actions: `load`, `arrive(ask)`, `settle(ask)`, `flush`, `jump`.
 * Bounds: three asks over two agents (two share one agent).
 * Properties: an ask is announced at most once; one already waiting at load is
 * never announced; only a pending ask is announced; a jump lands on a blocked
 * agent and leaves the one on screen when another is blocked.
 * Exclusions: the settle timer (covered as `flush` being free to interleave),
 * expiry, focus and opt-in gates, notification text, DOM, React.
 *
 * @covers packages/web/src/client/attention/inbox/announce-model.ts
 * @covers packages/web/src/client/attention/inbox/inbox-model.ts
 */
import { askKey, observeAsks, takeDue } from '../src/client/attention/inbox/announce-model.ts';
import { nextBlocked, selectWaiting, type WaitingAsk } from '../src/client/attention/inbox/inbox-model.ts';

type AskName = 'a' | 'b' | 'c';
type Life = 'unborn' | 'pending' | 'settled';
type Agent = 'none' | 's1' | 's2';

const ASKS: Record<AskName, WaitingAsk> = {
  a: { id: 'a', sessionId: 's1', createdAt: 1 },
  b: { id: 'b', sessionId: 's1', createdAt: 2 },
  c: { id: 'c', sessionId: 's2', createdAt: 1 },
};
const NAMES: readonly AskName[] = ['a', 'b', 'c'];

let lifeA: Life = 'unborn';
let lifeB: Life = 'unborn';
let lifeC: Life = 'unborn';
let loaded = false;
let seenKeys: string[] = [];
let freshKeys: string[] = [];
let preloaded: string[] = [];
let announced: string[] = [];
let repeated = false;
let announcedSettled = false;
let current: Agent = 'none';
let jumpHolds = true;

const lifeOf = (name: AskName): Life => (name === 'a' ? lifeA : name === 'b' ? lifeB : lifeC);

const setLife = (name: AskName, life: Life): void => {
  if (name === 'a') lifeA = life;
  else if (name === 'b') lifeB = life;
  else lifeC = life;
};

const pendingAsks = (): WaitingAsk[] =>
  NAMES.filter((name) => lifeOf(name) === 'pending').map((name) => ASKS[name]);

const waiting = (): WaitingAsk[] => selectWaiting(pendingAsks(), 0);

const announceState = () => ({ seen: loaded ? new Set(seenKeys) : null, fresh: freshKeys });

const observe = (): void => {
  const next = observeAsks(announceState(), waiting());
  seenKeys = [...(next.seen ?? [])].sort();
  freshKeys = [...next.fresh].sort();
};

export const load = () => {
  if (loaded) return;
  preloaded = waiting().map(askKey).sort();
  observe();
  loaded = true;
};

export const arrive = (name: AskName) => {
  if (lifeOf(name) !== 'unborn') return;
  setLife(name, 'pending');
  if (loaded) observe();
};

export const settle = (name: AskName) => {
  if (lifeOf(name) !== 'pending') return;
  setLife(name, 'settled');
  if (loaded) observe();
};

export const flush = () => {
  if (!loaded) return;
  const taken = takeDue(announceState(), waiting());
  freshKeys = [...taken.state.fresh];
  for (const ask of taken.due) {
    const key = askKey(ask);
    if (announced.includes(key)) repeated = true;
    else announced = [...announced, key].sort();
    if (!pendingAsks().includes(ask)) announcedSettled = true;
  }
};

export const jump = () => {
  const agents = new Set(pendingAsks().map((ask) => ask.sessionId));
  const before = current;
  const target = nextBlocked(waiting(), before === 'none' ? null : before);
  if (target === undefined) {
    jumpHolds = agents.size === 0;
    return;
  }
  current = target.sessionId as Agent;
  jumpHolds = agents.has(current) && (agents.size === 1 || current !== before);
};

export const announcedAtMostOnce = () => !repeated;

export const preloadedNeverAnnounced = () => preloaded.every((key) => !announced.includes(key));

export const onlyPendingAnnounced = () => !announcedSettled;

export const jumpLandsOnBlockedAgent = () => jumpHolds;
