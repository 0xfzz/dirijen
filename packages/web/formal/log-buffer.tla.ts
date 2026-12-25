/**
 * DIRECT — exercises `packages/web/src/server/log-buffer.ts` (`LogBuffer`
 * push/list/subscribe/eviction/filter/afterId/limit with an injectable clock,
 * `parseCoreLogLine`, and the opt-in `tapStderrLogs` adapter over an injected
 * fake stderr port).
 *
 * State: push step 0..5, last push id, default/filtered/limited/afterId list id
 * strings, lastId, listener call count, subscribe active flag, parse/tap
 * scenario (`lastCase`, `caseHolds`).
 * Bounds: ring capacity 3, 5 pushes alternating levels/sources with optional
 * data, one listener, fixed literal parse/tap fixtures, injected clocks 7/9.
 * Properties: ids start at 1 and increase by one; ring retains the newest 3 in
 * order; `lastId` equals the newest id; list preserves chronological order;
 * level/source filters narrow exactly; limit takes newest matching entries in
 * chronological order and returns no entries for zero/negative/NaN limits;
 * `afterId` is exclusive; unsubscribed listeners receive no later pushes;
 * parsed core log lines decode JSON payloads, keep a message fallback, reject
 * non-matching prefixes, and normalize empty/whitespace; injected clocks
 * timestamp buffer entries; the stderr tap forwards writes to the injected
 * port, captures split lines with the injected clock, and detaches idempotently
 * restoring the original write method without touching process.stderr.
 * Exclusions: the default process.stderr stream binding, UI SSE delivery.
 */
import {
  LogBuffer,
  parseCoreLogLine,
  type StderrWritePort,
  tapStderrLogs,
} from '../src/server/log-buffer.ts';

type Level = 'debug' | 'info' | 'warn' | 'error';
type Source = 'web' | 'core';
type ParseCase =
  | 'empty'
  | 'non_match'
  | 'plain'
  | 'json_msg'
  | 'json_no_msg'
  | 'json_extra'
  | 'bad_json'
  | 'whitespace'
  | 'injected_clock_and_stderr_port';

const buffer = new LogBuffer(3);
let listenerCalls = 0;
let listenerActive = true;
const unsubscribe = buffer.subscribe(() => {
  listenerCalls += 1;
});

let step: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 0;
let unsubStep: 1 | 2 | 3 | 4 | 5 | 6 = 6;
let lastPushId = 0;
let lastId = 0;
let defaultIds = '';
let levelIds = '';
let sourceIds = '';
let limitedIds = '';
let afterIds = '';

const idsOf = (entries: readonly { id: number }[]): string => entries.map((entry) => entry.id).join('|');

const pushFixed = (
  level: Level,
  source: Source,
  message: string,
  expectedStep: 0 | 1 | 2 | 3 | 4,
  data?: Record<string, unknown>,
) => {
  if (step !== expectedStep) return;
  const entry = buffer.push({
    level,
    source,
    message,
    ...(data !== undefined ? { data } : {}),
    ts: expectedStep + 1,
  });
  lastPushId = entry.id;
  lastId = buffer.lastId();
  step = (step + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  if (step === 3) {
    defaultIds = idsOf(buffer.list());
  }
  if (step === 4) {
    levelIds = idsOf(buffer.list({ level: 'warn' }));
    sourceIds = idsOf(buffer.list({ source: 'core' }));
  }
  if (step === 5) {
    limitedIds = idsOf(buffer.list({ limit: 2 }));
    afterIds = idsOf(buffer.list({ afterId: 3 }));
  }
};

export const pushInfoServer = () => pushFixed('info', 'web', 'm1', 0);
export const pushWarnCore = () => pushFixed('warn', 'core', 'm2', 1, { n: 2 });
export const pushErrorServer = () => pushFixed('error', 'web', 'm3', 2);
export const pushDebugCore = () => pushFixed('debug', 'core', 'm4', 3, { n: 4 });
export const pushInfoCore = () => pushFixed('info', 'core', 'm5', 4);

export const unsubscribeListener = () => {
  if ((step !== 3 && step !== 4 && step !== 5) || unsubStep !== 6) return;
  unsubStep = step;
  listenerActive = false;
  unsubscribe();
};

let lastCase: ParseCase | 'none' = 'none';
let caseHolds = true;

const evaluateParse = (id: ParseCase): boolean => {
  if (id === 'empty') {
    const parsed = parseCoreLogLine('[dirijen:info]   ');
    return parsed?.level === 'info' && parsed.message === '(empty)' && parsed.data === undefined;
  }
  if (id === 'non_match') {
    return (
      parseCoreLogLine('[other:info] hi') === null &&
      parseCoreLogLine('dirijen:info hi') === null &&
      parseCoreLogLine('[dirijen:trace] hi') === null
    );
  }
  if (id === 'plain') {
    const parsed = parseCoreLogLine('[dirijen:warn] plain message');
    return parsed?.level === 'warn' && parsed.message === 'plain message' && parsed.data === undefined;
  }
  if (id === 'json_msg') {
    const parsed = parseCoreLogLine('[dirijen:error] {"msg":"boom"}');
    return parsed?.level === 'error' && parsed.message === 'boom' && parsed.data === undefined;
  }
  if (id === 'json_no_msg') {
    const parsed = parseCoreLogLine('[dirijen:debug] {"x":1}');
    return parsed?.level === 'debug' && parsed.message === '{"x":1}' && parsed.data?.['x'] === 1;
  }
  if (id === 'json_extra') {
    const parsed = parseCoreLogLine('[dirijen:info] {"msg":"ok","x":2}');
    return parsed?.level === 'info' && parsed.message === 'ok' && parsed.data?.['x'] === 2;
  }
  if (id === 'bad_json') {
    const parsed = parseCoreLogLine('[dirijen:info] {bad');
    return parsed?.level === 'info' && parsed.message === '{bad' && parsed.data === undefined;
  }
  if (id === 'whitespace') {
    return (
      parseCoreLogLine('[dirijen:info] {"msg":"  "}')?.message === '{"msg":"  "}' &&
      parseCoreLogLine('[dirijen:info] []')?.message === '[]'
    );
  }
  // injected_clock_and_stderr_port
  const clocked = new LogBuffer({ maxEntries: 2, now: () => 7 });
  if (clocked.push({ source: 'web', level: 'info', message: 'clock' }).ts !== 7) return false;
  const forwarded: string[] = [];
  const originalWrite = (chunk: Uint8Array | string): boolean => {
    forwarded.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  };
  const stream: StderrWritePort = {
    write(chunk, encodingOrCb, cb) {
      void encodingOrCb;
      void cb;
      return originalWrite(chunk);
    },
  };
  const originalMethod = stream.write;
  const tapped = new LogBuffer({ now: () => 9 });
  const detach = tapStderrLogs(tapped, { stderr: stream, now: () => 9 });
  stream.write('[dirijen:info] {"msg":"tap ');
  stream.write('line"}\n');
  detach();
  detach();
  const captured = tapped.list();
  return (
    stream.write === originalMethod &&
    forwarded.join('') === '[dirijen:info] {"msg":"tap line"}\n' &&
    captured.length === 1 &&
    captured[0]?.message === 'tap line' &&
    captured[0]?.ts === 9
  );
};

export const checkParseCase = (id: ParseCase) => {
  lastCase = id;
  caseHolds = evaluateParse(id);
};

export const logBufferHolds = () => {
  if (step === 0) return lastPushId === 0 && lastId === 0;
  if (lastPushId < 1 || lastPushId > 5 || lastId !== lastPushId) return false;
  if (listenerCalls !== Math.min(step, unsubStep)) return false;
  if (step === 3 && defaultIds !== '1|2|3') return false;
  if (step === 5) {
    if (defaultIds !== '1|2|3') return false;
    if (levelIds !== '2' || sourceIds !== '2|4') return false;
    if (
      limitedIds !== '4|5' ||
      afterIds !== '4|5' ||
      idsOf(buffer.list({ limit: 0 })) !== '' ||
      idsOf(buffer.list({ limit: -1 })) !== '' ||
      idsOf(buffer.list({ limit: Number.NaN })) !== '' ||
      buffer
        .list()
        .map((e) => e.id)
        .join('|') !== '3|4|5'
    )
      return false;
  }
  return step <= 5 && listenerActive === (unsubStep === 6);
};

export const parseCasesHold = () => lastCase === 'none' || caseHolds;
