/**
 * Synthetic deterministic fixtures for `@dirijen/web` benchmarks.
 *
 * Uses neutral synthetic paths (`/workspace/...`) and temporary OS directories;
 * never embeds local machine info or real user state.
 */

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AdapterInfo,
  Dirijen,
  EventFilter,
  Message,
  Session,
  StreamItem,
  Turn,
} from '@dirijen/protocol';
import { createDisabledAuthService } from '../../src/server/auth.ts';
import { createClientState, type ClientState } from '../../src/server/client-state.ts';
import { createDefaultHttpServerAdapter } from '../../src/server/http-server.ts';
import { LogBuffer } from '../../src/server/log-buffer.ts';
import { createPluginManager, type PluginManager } from '../../src/server/plugins/manager.ts';
import { createPluginRoutesModule } from '../../src/server/routes/plugins.ts';
import { openWebDatabase, type WebDatabase } from '../../src/server/state/sqlite-db.ts';
import { createFetchWire } from '../../src/server/wire.ts';
import { WEB_ROOT } from './runner.ts';

export interface BenchDirijenController {
  readonly dirijen: Dirijen;
  readonly seedSession: (opts?: {
    id?: string;
    cwd?: string;
    title?: string;
    messageCount?: number;
    lastSeq?: number;
    state?: Session['state'];
  }) => Session;
  readonly pushStreamItem: (item: Omit<StreamItem, 'seq' | 'at'> & { at?: number }) => StreamItem;
  readonly pushAgentDelta: (sessionId: string, turnId: string, text: string) => StreamItem;
  readonly activeSubscriberCount: () => number;
  readonly clearHistory: () => void;
}

interface SubscriberQueue {
  readonly filter?: EventFilter;
  readonly queue: StreamItem[];
  queueHead: number;
  wake: (() => void) | null;
  closed: boolean;
}

function buildRichBlocks(messageIndex: number): Message['blocks'] {
  const kind = messageIndex % 4;
  if (kind === 0) {
    return [
      {
        type: 'text',
        text: [
          `## Analysis Step ${messageIndex}`,
          '',
          'Checked module boundaries across `packages/web/src` and verified strict invariants:',
          '- Streaming delta folding keeps sequence monotonicity.',
          '- Virtual viewport preserves anchor stability while scrolling.',
          '',
          '```ts',
          `export function step${messageIndex}(items: readonly number[]): number {`,
          '  let total = 0;',
          '  for (let i = 0; i < items.length; i += 1) {',
          '    total += items[i] ?? 0;',
          '  }',
          '  return total;',
          '}',
          '```',
        ].join('\n'),
      },
    ];
  }
  if (kind === 1) {
    return [
      {
        type: 'thinking',
        text: `Evaluating performance impact of change batch #${messageIndex} across state store and SSE wire.`,
      },
      {
        type: 'tool_call',
        id: `tool_${messageIndex}`,
        name: 'Edit',
        title: `Edit src/module-${messageIndex % 25}.ts`,
        kind: 'edit',
        status: 'ok',
        input: JSON.stringify({
          file_path: `/workspace/src/module-${messageIndex % 25}.ts`,
          old_string: 'const limit = 100;',
          new_string: `const limit = ${100 + messageIndex};`,
        }),
        result: { updated: true },
        locations: [{ path: `/workspace/src/module-${messageIndex % 25}.ts`, line: 12 }],
      },
      {
        type: 'diff',
        path: `/workspace/src/module-${messageIndex % 25}.ts`,
        toolId: `tool_${messageIndex}`,
        change: 'edit',
        unified: [
          `--- a/src/module-${messageIndex % 25}.ts`,
          `+++ b/src/module-${messageIndex % 25}.ts`,
          '@@ -10,3 +10,3 @@ export function run() {',
          '-  const limit = 100;',
          `+  const limit = ${100 + messageIndex};`,
          '   return limit;',
          '}',
        ].join('\n'),
      },
    ];
  }
  if (kind === 2) {
    return [
      {
        type: 'tool_call',
        id: `read_${messageIndex}`,
        name: 'Read',
        title: `Read src/module-${messageIndex % 20}.ts`,
        kind: 'read',
        status: 'ok',
        input: { path: `/workspace/src/module-${messageIndex % 20}.ts` },
        result: { lines: 120 },
        locations: [{ path: `/workspace/src/module-${messageIndex % 20}.ts`, line: 1 }],
      },
      {
        type: 'text',
        text: `Inspected [module-${messageIndex % 20}.ts](src/module-${messageIndex % 20}.ts) — zero blocking loops detected.`,
      },
    ];
  }
  return [
    {
      type: 'text',
      text: `Prompt batch ${messageIndex}: verify memory overhead and re-render isolation across panes.`,
    },
  ];
}

export function buildSyntheticMessages(
  sessionId: string,
  count: number,
  startSeq = 1,
): Message[] {
  const baseTime = 1_750_000_000_000;
  const out: Message[] = [];
  for (let i = 0; i < count; i += 1) {
    const seq = startSeq + i * 2;
    const isUser = i % 4 === 3;
    out.push({
      id: `msg_${sessionId}_${i}`,
      sessionId,
      seq,
      at: baseTime + i * 1000,
      turnId: `turn_${Math.floor(i / 2)}`,
      role: isUser ? 'user' : 'assistant',
      blocks: buildRichBlocks(i),
    });
  }
  return out;
}

export function createBenchDirijen(opts: { defaultCwd?: string } = {}): BenchDirijenController {
  const defaultCwd = opts.defaultCwd ?? '/workspace/synthetic-project';
  const adapters: AdapterInfo[] = [
    {
      id: 'demo',
      name: 'Synthetic Bench Harness',
      tier: 'T1',
      auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
      attention: {
        structured: true,
        kinds: ['permission'],
        outcomes: ['selected', 'cancelled'],
        persistence: 'none',
        policyBinding: false,
        policyIntercept: false,
      },
      probe: { installed: true, binary: 'node', version: '22.0.0', auth: { state: 'unknown' } },
      source: 'user',
      capabilities: {
        streaming: true,
        resume: true,
        mcp: false,
        modes: true,
        images: true,
        compact: true,
        fork: true,
      },
      models: { selectable: true, listable: true },
      quota: { reportable: true },
      session: { longLived: true, importable: false, history: false },
      permissions: { modes: [{ id: 'ask', name: 'Ask' }, { id: 'bypass', name: 'Bypass' }] },
      effort: { levels: [] },
    },
  ];

  const sessions = new Map<string, Session>();
  const messagesBySession = new Map<string, Message[]>();
  const history: StreamItem[] = [];
  const subscribers = new Set<SubscriberQueue>();
  let nextSeq = 1;
  let sessionCounter = 0;

  const pushStreamItem = (
    item: Omit<StreamItem, 'seq' | 'at'> & { at?: number },
  ): StreamItem => {
    const stamped = {
      ...item,
      seq: nextSeq++,
      at: item.at ?? Date.now(),
    } as StreamItem;
    history.push(stamped);
    if (history.length > 20_000) {
      history.splice(0, history.length - 20_000);
    }
    const targetSession = stamped.sessionId;
    const target = targetSession ? sessions.get(targetSession) : undefined;
    if (target) {
      target.lastSeq = stamped.seq;
      target.updatedAt = stamped.at;
    }
    for (const sub of subscribers) {
      if (sub.closed) continue;
      if (sub.filter?.sessionId && sub.filter.sessionId !== stamped.sessionId) continue;
      sub.queue.push(stamped);
      if (sub.wake) {
        const wake = sub.wake;
        sub.wake = null;
        wake();
      }
    }
    return stamped;
  };

  const seedSession: BenchDirijenController['seedSession'] = (seedOpts = {}) => {
    const id = seedOpts.id ?? `sess_${++sessionCounter}`;
    const now = Date.now();
    const messageCount = seedOpts.messageCount ?? 0;
    const msgs = messageCount > 0 ? buildSyntheticMessages(id, messageCount, nextSeq) : [];
    const lastSeq = seedOpts.lastSeq ?? (msgs.at(-1)?.seq ?? nextSeq++);
    if (msgs.length > 0) {
      nextSeq = lastSeq + 1;
    }
    const session: Session = {
      id,
      adapterId: 'demo',
      parentSessionId: null,
      cwd: seedOpts.cwd ?? defaultCwd,
      title: seedOpts.title ?? `Benchmark Session ${id}`,
      state: seedOpts.state ?? 'idle',
      nativeId: `native_${id}`,
      forkFrom: null,
      commands: [],
      model: 'synthetic-fast',
      activeModel: 'synthetic-fast',
      permissionMode: 'ask',
      availableModes: [
        { id: 'ask', name: 'Ask' },
        { id: 'bypass', name: 'Bypass' },
      ],
      modeCurrent: 'ask',
      availableEfforts: [],
      createdAt: now,
      updatedAt: now,
      lastSeq,
      pendingAttention: [],
      generation: 1,
      preAuthorized: false,
      onNoAnswer: 'deny',
      preAuthorize: null,
    };
    sessions.set(id, session);
    messagesBySession.set(id, msgs);
    return session;
  };

  const dirijen: Dirijen = {
    adapters: {
      list: async () => adapters,
      get: async (id) => {
        const found = adapters.find((a) => a.id === id);
        if (!found) throw Object.assign(new Error(`Unknown adapter: ${id}`), { code: 'NOT_FOUND' });
        return found;
      },
      refresh: async (id) => {
        const found = adapters.find((a) => a.id === id);
        if (!found) throw Object.assign(new Error(`Unknown adapter: ${id}`), { code: 'NOT_FOUND' });
        return found;
      },
      register: async (adapter) => {
        void adapter;
      },
      unregister: async () => false,
      models: async () => [{ id: 'synthetic-fast', name: 'Synthetic Fast' }],
      quota: async () => [],
      login: async () => ({ ok: true, detail: 'ok' }),
      listNative: async () => [],
      commands: async () => [],
      mcpServers: async () => [],
      inspectIntegrations: async (_id, opts) =>
        opts.targets.map((target) => ({
          id: target.id,
          kind: target.kind,
          installed: false,
          supported: true,
        })),
      installIntegration: async (_id, opts) => ({
        id: opts.target.id,
        kind: opts.target.kind,
        installed: true,
        supported: true,
        upToDate: true,
      }),
    },
    sessions: {
      create: async (init) =>
        seedSession({
          cwd: init.cwd,
          ...(init.title !== undefined ? { title: init.title } : {}),
        }),
      get: async (id) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        return s;
      },
      list: async (filter) => {
        const all = Array.from(sessions.values());
        if (!filter?.adapterId && !filter?.state) return all;
        return all.filter((s) => {
          if (filter.adapterId && s.adapterId !== filter.adapterId) return false;
          if (filter.state && s.state !== filter.state) return false;
          return true;
        });
      },
      prompt: async (id, prompt) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        const text = typeof prompt === 'string' ? prompt : prompt.text;
        const turnId = `turn_${Date.now()}_${nextSeq}`;
        const list = messagesBySession.get(id) ?? [];
        const userSeq = nextSeq++;
        list.push({
          id: `msg_${userSeq}`,
          sessionId: id,
          seq: userSeq,
          at: Date.now(),
          turnId,
          role: 'user',
          blocks: [{ type: 'text', text }],
        });
        messagesBySession.set(id, list);
        pushStreamItem({
          stream: 'runtime',
          sessionId: id,
          event: { type: 'prompt.submitted', sessionId: id, turnId, text },
        } as Omit<StreamItem, 'seq' | 'at'>);
        const turn: Turn = {
          id: turnId,
          sessionId: id,
          startedAt: Date.now(),
          done: Promise.resolve({
            id: turnId,
            sessionId: id,
            status: 'completed',
            events: [],
          }),
        } as unknown as Turn;
        return turn;
      },
      setModel: async (id, model) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        if (model == null) delete s.model;
        else s.model = model;
        return s;
      },
      setMode: async (id, mode) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        if (mode == null) delete s.permissionMode;
        else s.permissionMode = mode;
        return s;
      },
      setEffort: async (id, effort) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        if (effort === null) delete s.effort;
        else s.effort = effort;
        return s;
      },
      commands: async () => [],
      fork: async (id) => seedSession({ title: `Fork of ${id}` }),
      resumeLatest: async () => seedSession(),
      interrupt: async () => {},
      steer: async () => {},
      resume: async (id) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        return s;
      },
      close: async () => {},
      messages: async (id) => messagesBySession.get(id) ?? [],
      snapshot: async (id) => ({
        messages: messagesBySession.get(id) ?? [],
        headSeq: history.filter((item) => item.sessionId === id).at(-1)?.seq ?? 0,
      }),
      search: async (query) => {
        const q = query.q.toLowerCase();
        return Array.from(sessions.values())
          .filter((s) => !query.adapterId || s.adapterId === query.adapterId)
          .filter((s) => !query.cwd || s.cwd === query.cwd)
          .filter((s) => q === '' || `${s.title ?? ''} ${s.cwd} ${s.id}`.toLowerCase().includes(q))
          .slice(0, query.limit ?? 10)
          .map((s) => ({
            sessionId: s.id,
            adapterId: s.adapterId,
            title: s.title ?? null,
            cwd: s.cwd,
            updatedAt: s.updatedAt,
            nativeId: s.nativeId,
            score: 0,
            snippets: [],
          }));
      },
      recall: async (id) => {
        const s = sessions.get(id);
        const text = (messagesBySession.get(id) ?? [])
          .flatMap((m) => m.blocks.flatMap((b) => ('text' in b && typeof b.text === 'string' ? [b.text] : [])))
          .join('\n');
        return {
          sessionId: id,
          ...(s?.title !== undefined ? { title: s.title } : {}),
          adapterId: s?.adapterId ?? 'bench',
          cwd: s?.cwd ?? '',
          updatedAt: s?.updatedAt ?? 0,
          markdown: text,
          chars: text.length,
          truncated: false,
        };
      },
      compact: async () => ({ status: 'completed' as const, tokensBefore: 40_000, tokensAfter: 12_000 }),
      rollback: async () => {},
      importNative: async () => seedSession(),
      nativeHistory: async () => ({ messages: [], hasMore: false }),
      view: async () => ({
        sessionId: 'bench',
        view: 'brief' as const,
        source: 'dirijen-log' as const,
        projectionHeadSeq: 0,
        markdown: '',
        lines: [],
        pointers: [],
        totalLines: 0,
        tokens: 0,
        truncated: false,
      }),
      resolvePointer: async (pointer) => ({
        sessionId: pointer.sessionId,
        source: 'dirijen-log' as const,
        projectionHeadSeq: 0,
        currentHeadSeq: 0,
        startLine: pointer.startLine,
        endLine: pointer.endLine,
        lines: [],
        markdown: '',
        stale: false,
        truncated: false,
      }),
      recallPreview: async (_id, opts) => ({
        query: opts?.query ?? '',
        candidates: [],
        totalTokens: 0,
      }),
      recallStats: async () => ({ sessions: sessions.size, chunks: 0 }),
      rebuildRecallIndex: async () => ({ sessions: sessions.size, chunks: 0 }),
      setConfig: async (id) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        return s;
      },
      shell: async () => {},
      stopTask: async () => {},
      mcpServers: async () => [],
      prepare: async (id) => {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { code: 'NOT_FOUND' });
        return s;
      },
      delete: async (id) => {
        sessions.delete(id);
        messagesBySession.delete(id);
      },
    },
    attention: {
      list: async () => [],
      answer: async () => ({ accepted: true }) as unknown as ReturnType<Dirijen['attention']['answer']>,
    },
    policy: {
      add: () => {},
      explain: async () => ({ outcome: 'allow', reason: 'bench' }) as unknown as ReturnType<Dirijen['policy']['explain']>,
    },
    events: {
      lastSeq: async (sessionId) =>
        sessionId === undefined
          ? (history.at(-1)?.seq ?? 0)
          : (history.filter((item) => item.sessionId === sessionId).at(-1)?.seq ?? 0),
      history: async (filter) => {
        const since = filter?.since ?? 0;
        return history.filter((item) => {
          if (item.seq <= since) return false;
          if (filter?.sessionId && item.sessionId !== filter.sessionId) return false;
          return true;
        });
      },
      agentHistory: async () => [],
      subscribe(filter?: EventFilter): AsyncIterable<StreamItem> {
        const sub: SubscriberQueue = {
          ...(filter !== undefined ? { filter } : {}),
          queue: [],
          queueHead: 0,
          wake: null,
          closed: false,
        };
        subscribers.add(sub);
        const since = filter?.since ?? 0;
        if (since >= 0) {
          for (const item of history) {
            if (item.seq <= since) continue;
            if (filter?.sessionId && item.sessionId !== filter.sessionId) continue;
            sub.queue.push(item);
          }
        }
        return {
          [Symbol.asyncIterator]() {
            return {
              async next(): Promise<IteratorResult<StreamItem>> {
                while (sub.queueHead >= sub.queue.length && !sub.closed) {
                  if (sub.queue.length > 0) {
                    sub.queue.length = 0;
                    sub.queueHead = 0;
                  }
                  await new Promise<void>((resolve) => {
                    sub.wake = resolve;
                  });
                }
                const nextItem = sub.queue[sub.queueHead];
                if (nextItem) {
                  sub.queue[sub.queueHead] = undefined as unknown as StreamItem;
                  sub.queueHead += 1;
                  if (sub.queueHead >= sub.queue.length) {
                    sub.queue.length = 0;
                    sub.queueHead = 0;
                  }
                  return { value: nextItem, done: false };
                }
                return { value: undefined, done: true };
              },
              async return(): Promise<IteratorResult<StreamItem>> {
                sub.closed = true;
                subscribers.delete(sub);
                if (sub.wake) {
                  const w = sub.wake;
                  sub.wake = null;
                  w();
                }
                return { value: undefined, done: true };
              },
            };
          },
        };
      },
    },
    close: async () => {
      for (const sub of subscribers) {
        sub.closed = true;
        if (sub.wake) {
          const w = sub.wake;
          sub.wake = null;
          w();
        }
      }
      subscribers.clear();
    },
  };

  return {
    dirijen,
    seedSession,
    pushStreamItem,
    pushAgentDelta: (sessionId, turnId, text) =>
      pushStreamItem({
        stream: 'agent',
        adapterId: 'demo',
        parentSessionId: null,
        sessionId,
        turnId,
        event: { type: 'text.delta', text },
      } as Omit<StreamItem, 'seq' | 'at'>),
    activeSubscriberCount: () => subscribers.size,
    clearHistory: () => {
      history.length = 0;
    },
  };
}

export interface SyntheticBenchServer {
  readonly url: string;
  readonly stateDir: string;
  readonly workspaceDir: string;
  readonly workspaceId: string;
  readonly sessionIds: readonly string[];
  readonly controller: BenchDirijenController;
  readonly clientState: ClientState;
  readonly webDb: WebDatabase;
  readonly logBuffer: LogBuffer;
  readonly pluginManager: PluginManager;
  readonly dispose: () => Promise<void>;
}

/**
 * Create a synthetic workspace directory initialized as a real git repository
 * with `totalFiles` files and `modifiedFiles` unstaged edits + untracked files.
 */
export async function createSyntheticGitRepo(
  totalFiles = 1000,
  modifiedFiles = 50,
): Promise<{ readonly dir: string; readonly dispose: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-bench-repo-'));
  const srcDir = join(dir, 'src');
  await mkdir(srcDir, { recursive: true });

  const subDirs = 10;
  for (let d = 0; d < subDirs; d += 1) {
    await mkdir(join(srcDir, `mod-${d}`), { recursive: true });
  }

  await Promise.all(
    Array.from({ length: totalFiles }, (_, i) => {
      const sub = `mod-${i % subDirs}`;
      const path = join(srcDir, sub, `file-${String(i).padStart(4, '0')}.ts`);
      return writeFile(
        path,
        [
          `export const ID_${i} = ${i};`,
          `export function compute_${i}(input: number): number {`,
          `  return input * ${i + 1} + 7;`,
          '}',
          '',
        ].join('\n'),
        'utf8',
      );
    }),
  );

  // One larger 100 KB code file for file read benchmarks
  const bigLines = Array.from(
    { length: 2200 },
    (_, i) => `export const ITEM_${i} = 'synthetic-benchmark-record-${i}-value';`,
  ).join('\n');
  await writeFile(join(srcDir, 'large-file.ts'), bigLines, 'utf8');

  const runGit = (args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Bench User',
        GIT_AUTHOR_EMAIL: 'bench@example.com',
        GIT_COMMITTER_NAME: 'Bench User',
        GIT_COMMITTER_EMAIL: 'bench@example.com',
      },
    });

  runGit(['init', '-q']);
  runGit(['add', '.']);
  runGit(['commit', '-q', '-m', 'Synthetic initial commit']);

  await Promise.all(
    Array.from({ length: modifiedFiles }, (_, i) => {
      const sub = `mod-${i % subDirs}`;
      const path = join(srcDir, sub, `file-${String(i).padStart(4, '0')}.ts`);
      return writeFile(
        path,
        [
          `export const ID_${i} = ${i};`,
          `export function compute_${i}(input: number): number {`,
          `  const adjusted = input + ${i % 13};`,
          `  return adjusted * ${i + 2} + 11;`,
          '}',
          '',
        ].join('\n'),
        'utf8',
      );
    }),
  );

  return {
    dir,
    dispose: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export async function startBenchServer(opts: {
  sessionCount?: number;
  messagesPerPrimarySession?: number;
  withGitRepo?: boolean;
  repoFileCount?: number;
  repoModifiedCount?: number;
} = {}): Promise<SyntheticBenchServer> {
  const sessionCount = opts.sessionCount ?? 20;
  const messagesPerPrimary = opts.messagesPerPrimarySession ?? 250;
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-bench-state-'));
  const repo = opts.withGitRepo
    ? await createSyntheticGitRepo(opts.repoFileCount ?? 1000, opts.repoModifiedCount ?? 50)
    : null;
  const workspaceDir = repo?.dir ?? (await mkdtemp(join(tmpdir(), 'dirijen-bench-ws-')));

  const controller = createBenchDirijen({ defaultCwd: workspaceDir });
  const webDb = await openWebDatabase(stateDir);
  const clientState = await createClientState(stateDir, undefined, webDb);
  const logBuffer = new LogBuffer();

  for (let i = 0; i < 40; i += 1) {
    logBuffer.push({
      source: i % 2 === 0 ? 'web' : 'core',
      level: i % 10 === 0 ? 'warn' : 'info',
      message: `Synthetic startup log line #${i}`,
    });
  }

  const ws = await clientState.createWorkspace({ name: 'Bench Workspace' });
  const sessionIds: string[] = [];

  for (let i = 0; i < sessionCount; i += 1) {
    const id = `bench_sess_${i}`;
    const msgCount = i === 0 ? messagesPerPrimary : 12;
    const sess = controller.seedSession({
      id,
      cwd: workspaceDir,
      title: `Bench Session ${i}`,
      messageCount: msgCount,
    });
    await clientState.onSessionCreated(sess, ws.id);
    sessionIds.push(id);
  }

  const auth = createDisabledAuthService();
  const pluginManager = await createPluginManager({
    db: webDb.db,
    dirijen: controller.dirijen,
    clientState,
    auth,
    logBuffer,
    version: '0.1.0',
    startedAt: Date.now(),
    cwd: workspaceDir,
    defaultAttentionTimeoutMs: 60_000,
    sources: [],
    safeMode: true,
    harnessProviders: [{ id: 'demo' }],
  });

  const wire = createFetchWire({
    dirijen: controller.dirijen,
    clientState,
    logBuffer,
    auth,
    webRoot: join(WEB_ROOT, 'public'),
    version: '0.1.0-bench',
    startedAt: Date.now(),
    attentionTimeoutMs: 60_000,
    hooks: pluginManager.hooks,
    pluginManager,
    extraModules: [createPluginRoutesModule(pluginManager)],
  });

  const adapter = createDefaultHttpServerAdapter();
  const handle = await adapter.listen({ host: '127.0.0.1', port: 0 }, (req, conn) =>
    wire.fetch(req, { remoteAddress: conn.remoteAddress, encrypted: conn.encrypted }),
  );

  return {
    url: handle.url,
    stateDir,
    workspaceDir,
    workspaceId: ws.id,
    sessionIds,
    controller,
    clientState,
    webDb,
    logBuffer,
    pluginManager,
    dispose: async () => {
      wire.dispose();
      await pluginManager.manager.shutdown().catch(() => {});
      await handle.close();
      await controller.dirijen.close();
      await clientState.close();
      await auth.close();
      await webDb.close();
      await rm(stateDir, { recursive: true, force: true });
      if (repo) await repo.dispose();
      else await rm(workspaceDir, { recursive: true, force: true });
    },
  };
}

export function generateMarkdownDoc(targetKb: number): string {
  const section = [
    '### Synthetic Performance Heading',
    '',
    'Paragraph with **bold text**, *italic emphasis*, `inline_code()`, and a [link](https://example.com/docs).',
    '',
    '| Metric | Baseline | Target | Status |',
    '|---|---:|---:|---|',
    '| Bundle size | 1300 KB | 400 KB | Check |',
    '| SSE p95 | 12 ms | 3 ms | Check |',
    '',
    '- Nested list item one with `key: value`',
    '  - Child bullet two checking indentation',
    '  - Child bullet three with [ref](src/app.ts)',
    '',
    '```typescript',
    'export function processDelta(prev: string, delta: string): string {',
    '  return `${prev}${delta}`;',
    '}',
    '```',
    '',
  ].join('\n');

  const chunks: string[] = [];
  let bytes = 0;
  const targetBytes = targetKb * 1024;
  let n = 0;
  while (bytes < targetBytes) {
    const next = `## Block ${n++}\n\n${section}`;
    chunks.push(next);
    bytes += next.length;
  }
  return chunks.join('\n');
}

export function generateCodeText(lines: number): string {
  const out = new Array<string>(lines);
  for (let i = 0; i < lines; i += 1) {
    if (i % 10 === 0) {
      out[i] = `export async function handler_${i}(ctx: Record<string, unknown>, count = ${i}): Promise<number> {`;
    } else if (i % 10 === 9) {
      out[i] = '}';
    } else {
      out[i] = `  const v_${i} = "synthetic-value-${i}"; // comment line ${i}`;
    }
  }
  return out.join('\n');
}

export function generateUnifiedPatch(hunkLines: number, fileCount = 20): string {
  const files: string[] = [];
  const linesPerFile = Math.max(10, Math.floor(hunkLines / fileCount));
  for (let f = 0; f < fileCount; f += 1) {
    files.push(`diff --git a/src/mod-${f}.ts b/src/mod-${f}.ts`);
    files.push(`--- a/src/mod-${f}.ts`);
    files.push(`+++ b/src/mod-${f}.ts`);
    files.push(`@@ -1,${linesPerFile} +1,${linesPerFile} @@ export function mod${f}() {`);
    for (let l = 0; l < linesPerFile; l += 1) {
      if (l % 4 === 1) {
        files.push(`-  const oldVal_${l} = ${l};`);
        files.push(`+  const newVal_${l} = ${l + 1};`);
      } else {
        files.push(`   const keep_${l} = ${l};`);
      }
    }
  }
  return files.join('\n');
}

export function generateCsv(rows: number): string {
  const out = new Array<string>(rows + 1);
  out[0] = 'id,name,status,latency_ms,notes';
  for (let i = 0; i < rows; i += 1) {
    out[i + 1] = `${i},"row_${i}",ok,${(i * 17) % 250},"synthetic, quoted note ${i}"`;
  }
  return out.join('\n');
}
