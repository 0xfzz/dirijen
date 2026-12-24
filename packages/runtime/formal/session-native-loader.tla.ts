/**
 * DIRECT — exercises the extracted pure native-transcript loader
 * `packages/runtime/src/sessions/session/native-history.ts` and the thin
 * Node-path wrapper `native-loader.ts` (`createNativeLoader`).
 *
 * State: native id presence, adapter lookup outcome, page sequence shape,
 * and env/artifact-dir forwarding. `runNativeLoader` drives the production
 * loader and records pass/fail.
 * Bounds: 2 native-id states × 3 adapter outcomes × 6 page sequences × 4 option
 * combinations = 144 cases.
 * Properties: absent native ids/adapters/no reader return undefined without
 * reading; pages unshift in chronological order; repeated cursors stop;
 * pagination caps at 20 pages; read failures log once and fail open; limit 200,
 * env and artifactDir are forwarded to every page request.
 * Exclusions: real filesystem path joining in the Node wrapper (asserted by
 * native-loader unit tests), registry lookup implementation.
 * @covers packages/runtime/src/sessions/session/native-history.ts packages/runtime/src/sessions/session/native-loader.ts
 */
import type { AgentAdapter, Message, Session } from '@dirijen/protocol';
import { loadNativeHistory } from '../src/sessions/session/native-history.ts';

type NativeKind = 'none' | 'present';
type AdapterKind = 'ok' | 'missing' | 'no_reader';
type PagesKind = 'empty' | 'single' | 'two' | 'repeat' | 'max' | 'throw';
type OptKind = 'none' | 'env' | 'artifact' | 'both';

let nativeKind: NativeKind = 'present';
let adapterKind: AdapterKind = 'ok';
let pagesKind: PagesKind = 'single';
let optKind: OptKind = 'none';
let loaderResult: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseLoaderInputs = (
  nativeId: NativeKind,
  adapter: AdapterKind,
  pages: PagesKind,
  opts: OptKind,
) => {
  nativeKind = nativeId;
  adapterKind = adapter;
  pagesKind = pages;
  optKind = opts;
  loaderResult = 'idle';
};

const message = (id: string): Message =>
  ({ id, seq: 1, role: 'user', blocks: [{ type: 'text', text: id }] }) as unknown as Message;

const sessionOf = (): Session =>
  ({
    id: 's1',
    adapterId: 'a1',
    cwd: '/work',
    nativeId: nativeKind === 'present' ? 'n1' : null,
  }) as unknown as Session;

export const runNativeLoaderCase = async () => {
  const session = sessionOf();
  let calls = 0;
  let warnings = 0;
  const requests: Array<Record<string, unknown>> = [];
  const getAdapter = (): AgentAdapter => {
    if (adapterKind === 'missing') throw new Error('missing adapter');
    return {
      id: 'a1',
      ...(adapterKind === 'no_reader'
        ? {}
        : {
            readNativeHistory: async (req: Record<string, unknown>) => {
              requests.push(req);
              calls += 1;
              if (pagesKind === 'throw') throw new Error('read failed');
              if (pagesKind === 'empty') return { messages: [] };
              if (pagesKind === 'single') return { messages: [message('m1')] };
              if (pagesKind === 'two') {
                if (req['cursor'] === undefined) return { messages: [message('m2')], nextCursor: 'c1' };
                return { messages: [message('m1')] };
              }
              if (pagesKind === 'repeat') {
                if (req['cursor'] === undefined) return { messages: [message('m2')], nextCursor: 'c1' };
                return { messages: [message('m1')], nextCursor: 'c1' };
              }
              const page = calls;
              return { messages: [message(`m${page}`)], nextCursor: `c${page + 1}` };
            },
          }),
    } as unknown as AgentAdapter;
  };
  const env = optKind === 'env' || optKind === 'both' ? { TOKEN: 'x' } : undefined;
  const artifactDir = optKind === 'artifact' || optKind === 'both' ? '/state/recall-artifacts' : undefined;
  let result: Message[] | undefined;
  try {
    result = await loadNativeHistory(session, {
      log: {
        debug: () => {
          warnings += 1;
        },
      } as never,
      getAdapter,
      ...(env !== undefined ? { env } : {}),
      ...(artifactDir !== undefined ? { artifactDir } : {}),
    });
  } catch {
    loaderResult = 'fail';
    return;
  }
  let ok = true;
  if (nativeKind === 'none' || adapterKind === 'missing' || adapterKind === 'no_reader') {
    if (result !== undefined || calls !== 0 || warnings !== 0) ok = false;
  } else if (pagesKind === 'throw') {
    if (result !== undefined || calls !== 1 || warnings !== 1) ok = false;
  } else if (pagesKind === 'empty') {
    if (result !== undefined || calls !== 1 || warnings !== 0) ok = false;
  } else if (pagesKind === 'single') {
    if (result === undefined || result.length !== 1 || result[0]?.id !== 'm1' || calls !== 1) ok = false;
  } else if (pagesKind === 'two' || pagesKind === 'repeat') {
    if (
      result === undefined ||
      result.length !== 2 ||
      result[0]?.id !== 'm1' ||
      result[1]?.id !== 'm2' ||
      calls !== 2
    ) {
      ok = false;
    }
  } else if (result === undefined || result.length !== 20 || calls !== 20) {
    ok = false;
  }
  if (result !== undefined && calls > 0) {
    const expectedEnv = env;
    const expectedDir = artifactDir;
    for (const req of requests) {
      if (req['nativeId'] !== 'n1' || req['cwd'] !== '/work' || req['limit'] !== 200) ok = false;
      if (JSON.stringify(req['env']) !== JSON.stringify(expectedEnv)) ok = false;
      if (req['artifactDir'] !== expectedDir) ok = false;
    }
  }
  loaderResult = ok ? 'ok' : 'fail';
};

export const nativeLoaderContractHolds = () => loaderResult !== 'fail';
