/**
 * Shared fixture: a real runtime plus a real coordination service over a scripted
 * fake harness. A participant's model name selects how its turns behave, so a test
 * can drive failures, cut-offs and slow turns without touching vendor adapters.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, Dirijen, Usage } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  type CoordHooksPort,
  type CoordMessage,
  type CoordService,
  type CoordServiceOptions,
  coordDbPath,
  createCoordService,
  type Participant,
  type SpawnParticipantInput,
} from '../src/index.ts';

/** Turn behaviour selected by model name. */
export const FAKE_MODELS = ['ok', 'err', 'soft', 'cut', 'refuse', 'long', 'slow', 'hold'] as const;
export type FakeModel = (typeof FAKE_MODELS)[number];

export interface RecordedPrompt {
  readonly model: string;
  readonly text: string;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until `check` returns a truthy value or fail with `label` after `timeoutMs`. */
export async function until<T>(
  label: string,
  check: () => T | Promise<T>,
  timeoutMs = 4000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await sleep(10);
  }
}

export interface World {
  readonly dir: string;
  readonly dirijen: Dirijen;
  readonly prompts: RecordedPrompt[];
  readonly service: CoordService;
  /** Release every `hold` turn. */
  release(): void;
  restart(): Promise<CoordService>;
  /** Restart the runtime too, so history comes back from disk as after a process restart. */
  reboot(): Promise<CoordService>;
  spawn(model: FakeModel, extra?: Partial<SpawnParticipantInput>): Promise<Participant>;
  /** A chat with its own run; `hold` keeps a turn it is prompted with open until `release`. */
  origin(model?: FakeModel): Promise<{ session: { id: string }; coord: Participant }>;
  get(id: Participant['id']): Promise<Participant>;
  /** Run a broker method as the participant bound to `actorSession`. */
  call(actorSession: string, method: string, params: Record<string, unknown>): Promise<unknown>;
  promptsFor(model: FakeModel): RecordedPrompt[];
  close(): Promise<void>;
}

function fakeAdapter(prompts: RecordedPrompt[], gate: { current: Promise<void> }, usage: Usage | undefined) {
  return defineAdapter({
    id: 'fake',
    name: 'Fake',
    tier: 'T1',
    probe: async () => ({ installed: true, binary: 'fake', version: '1', auth: { state: 'unknown' } }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    models: async () => FAKE_MODELS.map((id) => ({ id, name: id })),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch) {
      const model = launch.model ?? 'ok';
      return {
        nativeId: `native_${Math.random().toString(36).slice(2)}`,
        async *send(input): AsyncIterable<AgentEvent> {
          prompts.push({ model, text: typeof input === 'string' ? input : JSON.stringify(input) });
          if (model === 'slow') await sleep(400);
          if (model === 'hold') await gate.current;
          if (model === 'err') {
            yield { type: 'error', message: 'boom', fatal: true };
            return;
          }
          if (model === 'soft') yield { type: 'error', message: 'just a warning', fatal: false };
          if (model === 'long') yield { type: 'text.delta', text: `${'x'.repeat(3000)} FINAL-ANSWER` };
          else yield { type: 'text.delta', text: 'done' };
          const stopReason = model === 'cut' ? 'max_tokens' : model === 'refuse' ? 'refusal' : 'end_turn';
          yield { type: 'turn.completed', stopReason, ...(usage !== undefined ? { usage } : {}) };
        },
        async close() {},
      };
    },
  });
}

export interface WorldOptions {
  readonly hooks?: CoordHooksPort;
  readonly service?: Partial<CoordServiceOptions>;
  /** Spend every successful turn reports; omitted turns report none. */
  readonly usage?: Usage;
}

export async function createWorld(opts: WorldOptions = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'coord-world-'));
  const stateDir = join(dir, 'state');
  const prompts: RecordedPrompt[] = [];
  let open!: () => void;
  const gate = { current: new Promise<void>((resolve) => (open = resolve)) };
  const boot = (): Promise<Dirijen> =>
    createDirijen({ stateDir, adapters: [fakeAdapter(prompts, gate, opts.usage)] });
  let dirijen = await boot();
  const make = (): CoordService =>
    createCoordService({
      path: coordDbPath(stateDir),
      dirijen,
      stateDir,
      settleDelayMs: 20,
      wakeDebounceMs: 20,
      ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
      ...opts.service,
    });
  let service = make();
  for (const id of FAKE_MODELS) {
    await service.catalog.upsert({
      id,
      title: id,
      adapterId: 'fake',
      model: id,
      costTier: 'standard',
      capabilities: [id],
      goodFor: id,
      priority: 1,
      enabled: true,
    });
  }
  const world: World = {
    dir,
    get dirijen() {
      return dirijen;
    },
    prompts,
    get service() {
      return service;
    },
    release: () => open(),
    async restart() {
      await service.close();
      service = make();
      await service.reconcileOnBoot();
      return service;
    },
    async reboot() {
      await service.close();
      await dirijen.close();
      dirijen = await boot();
      service = make();
      await service.reconcileOnBoot();
      return service;
    },
    spawn: (model, extra = {}) =>
      service.participants.spawn({
        adapterId: 'fake',
        model,
        cwd: dir,
        role: 'worker',
        brief: 'go',
        ...extra,
      }),
    async origin(model = 'ok') {
      const session = await dirijen.sessions.create({
        adapterId: 'fake',
        model,
        cwd: dir,
        onNoAnswer: 'deny',
      });
      const coord = await service.ensureOriginRun({ sessionId: session.id, cwd: dir });
      return { session, coord };
    },
    get: async (id) => {
      const found = await service.participants.get(id);
      if (found === null) throw new Error(`no participant ${id}`);
      return found;
    },
    async call(actorSession, method, params) {
      const lease = await service.sessionActorLease(actorSession, { allowWorkingSession: true });
      const claims = await service.authority.verify(lease.token);
      if (claims === null) throw new Error('lease did not verify');
      const def = service.methods.get(method);
      if (def === undefined) throw new Error(`unknown method ${method}`);
      return def.handle(params, claims, { service, now: Date.now });
    },
    promptsFor: (model) => prompts.filter((p) => p.model === model),
    async close() {
      await service.close();
      await dirijen.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return world;
}

/** Run `body` with a fresh world and always tear it down. */
export async function withWorld(opts: WorldOptions, body: (world: World) => Promise<void>): Promise<void> {
  const world = await createWorld(opts);
  try {
    await body(world);
  } finally {
    await world.close();
  }
}

export type { CoordMessage };
