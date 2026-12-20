/**
 * `dirijen agent …` — the universal primitive surface over the P4 broker.
 *
 * Commands are a declarative table (one verb per primitive concept); the
 * broker owns single-writer state and all coordination logic stays in
 * `@dirijen/coordination`.
 */

import {
  CoordError,
  type CoordEvent,
  type CoordHostDescriptor,
  type CoordMessage,
  type CoordRun,
  type CoordService,
  type CoordStateEntry,
  channelAddress,
  coordDbPath,
  createCoordService,
  type EventReadResult,
  isPidAlive,
  type Participant,
  type ParticipantArtifact,
  readCoordHostDescriptor,
  startCoordHost,
  type WaitResult,
} from '@dirijen/coordination';
import { errorMessage } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
import { catalog } from './agent/commands/catalog.ts';
import { spawnCmd } from './agent/commands/spawn.ts';

import {
  type AgentCommand,
  clientFor,
  exitCodeFor,
  isParticipantEnv,
  parseJsonObjectFlag,
  parseListFlag,
  parseNonNegativeInt,
  parseTimeoutMs,
  printEventLine,
  printJson,
  printMessageLine,
  printPendingAskHint,
  restPositionals,
  stateDirFor,
} from './agent/helpers.ts';
import type { CliContext } from './commands.ts';
import { loadReadOnlyAdapters, wrapperSpecifiers } from './wrappers.ts';

export const AGENT_HELP = `dirijen agent — coordination primitives

  dirijen agent guide [--role coordinator|participant]
  dirijen agent run create [--cwd <dir>] [--run-kind <kind>] [--title "<t>"] [--meta '<json>'] [--json]
  dirijen agent run get [<rootId>] [--json]
  dirijen agent run list [--cwd <dir>] [--run-kind <kind>] [--state <state>] [--limit <n>] [--json]
  dirijen agent run close [<rootId>] [--state completed|failed|cancelled] [--json]
  dirijen agent catalog [--for <caps>] [--exclude <profile>] [--max-cost <tier>] [--all] [--discover] [--json]
  dirijen agent catalog set <profileId> --adapter <id> --model <id|none> --cost <tier> --capabilities <a,b> --good-for "<text>" [--scope db|user|workspace] [--json]
  dirijen agent catalog remove <profileId> [--scope db|user|workspace] [--json]
  dirijen agent spawn (--profile <id> | --for <caps> | --adapter <id> --model <id>) --role <label> [--task "<brief>"] [--defer] [--name <slug>] [--exclude <profiles>] [--max-cost <tier>] [--workspace shared|isolated|readonly] [--from-participant <id|name>] [--base-ref <ref>] [--inspect <ids>] [--depends-on <ids>] [--on-dep-failure fail|cancel|run_anyway] [--max-turns <n>] [--turn-timeout <s>] [--max-concurrent <n>] [--max-depth <n>] [--idempotency-key <key>] [--meta '<json>'] [--json]
  dirijen agent attach [<sessionId>] --role <label> [--name <slug>] [--root <id>] [--parent <id>] [--json]
  dirijen agent send <address|name> "<text>" [--kind <kind>] [--thread <id>] [--steer|--queue] [--no-wake] [--idempotency-key <key>] [--meta '<json>'] [--json]
  dirijen agent ask "<question>" [--to <address|name|parent>] [--options <a,b>] [--thread <id>] [--timeout <s>] [--no-wait] [--json]
  dirijen agent reply <messageId> (--answer "<text>" | --option <id>) [--detail "<text>"] [--json]
  dirijen agent inbox [--unread] [--no-ack] [--thread <id>] [--limit <n>] [--wait] [--timeout <s>] [--json]
  dirijen agent channel post <name> "<text>" [--kind <kind>] [--thread <id>] [--meta '<json>'] [--json]
  dirijen agent channel read <name> [--after-seq <n>] [--thread <id>] [--limit <n>] [--wait] [--timeout <s>] [--json]
  dirijen agent state get <key> [--root <id>] [--json]
  dirijen agent state put <key> --value '<json>' [--root <id>] [--json]
  dirijen agent state cas <key> --value '<json>' (--create | --expected-version <n>) [--root <id>] [--json]
  dirijen agent state list [--prefix <p>] [--limit <n>] [--root <id>] [--json]
  dirijen agent state delete <key> [--expected-version <n>] [--root <id>] [--json]
  dirijen agent progress "<one-line>" [--json]
  dirijen agent report --outcome succeeded|failed|blocked --summary "<result>" [--artifact name=path] [--json]
  dirijen agent event emit <recipe.name> [--data '<json>'] [--root <id>] [--subject <id>] [--json]
  dirijen agent wait [--after-seq <n>] [--root <id>] [--types <a,b>] [--subject <id>] [--subjects <a,b>] [--mode all|any|quorum:N] [--timeout <s>] [--json]
                 (always interrupts on any question/escalation in the run)
  dirijen agent events [--after-seq <n>] [--root <id>] [--types <a,b>] [--subject <id>] [--limit <n>] [--json]
  dirijen agent status [<participantId|name>] [--root <id>] [--role <role>] [--state <state>] [--json]
  dirijen agent cancel <participantId|name> [--reason <text>] [--cascade] [--json]
  dirijen agent diff <participantId|name> [--stat] [--json]
  dirijen agent integrate <participantId|name> --strategy merge|patch|cherry-pick|discard [--dry-run] [--keep-conflict] [--keep-worktree] [--json]
  dirijen agent daemon [--status|--stop] [--idle-ttl <s>] [--json]
`;

export const COORDINATION_MENTIONS_GUIDE = `Delegation mention block (<dirijen_coordination_mentions>):

When a prompt contains <dirijen_coordination_mentions>...</dirijen_coordination_mentions>, the
user inserted delegation mentions from the composer. The web UI has not spawned
or attached anything yet. Prepare each entry with the CLI before relying on it:

  <dirijen_coordination_mentions note="...">
    <mention kind="spawn" ref="..." profile="..." adapter="..." model="..." cost="..." role="..." name="..." workspace="shared|isolated" include-dirty="..." effort="..." permission="..." max-cost="..." auto-settle="on_turn_end|explicit_only" />
    <mention kind="attach" ref="..." session="ses_..." adapter="..." role="..." name="..." auto-settle="on_turn_end|explicit_only" />
  </dirijen_coordination_mentions>

- spawn: verify with \`dirijen agent catalog --json\`, then
  \`dirijen agent spawn --profile <profile> --role "<role>" --name <name> [flags matching attributes] --defer --json\`
  (deferred spawn waits for your instruction; brief/task is optional).
- attach: \`dirijen agent attach <session> --role "<role>" --name <name> --json\`
  (idempotent; TARGET_IN_OTHER_RUN exits 5).
- Then control ready targets with \`dirijen agent send <name> "<instruction>"\`.
  You may finish your turn after dispatching: child questions, permission
  escalations, and settlements wake this session automatically. When woken,
  inspect \`dirijen agent status --json\` / \`inbox --unread --json\`, answer
  every pending question/escalation (permissions included) with
  \`dirijen agent reply <messageId> --option <id>\` (or \`--answer "<text>"\`),
  then finish again if nothing remains pending. Use
  \`dirijen agent wait --after-seq <n> --root <root> --types message.question,attention.escalated,participant.settled --timeout 300 --json\`
  only when intentionally waiting inside a turn; it interrupts on every
  \`message.question\` or \`attention.escalated\` in the run even with narrow
  filters. Never use shell \`sleep\` to wait for agents.
- Do not bypass catalog readiness, model binding, cost ceilings, frontier
  authorization, or caps; report exit 2/4/5 failures to the user.`;

const guide: AgentCommand = async (ctx) => {
  const requestedRole = ctx.args.flag('role');
  const role = requestedRole ?? (isParticipantEnv() ? 'participant' : 'coordinator');
  ctx.out(`role: ${role}`);
  ctx.out(AGENT_HELP);
  if (role === 'coordinator') {
    ctx.out('');
    ctx.out(COORDINATION_MENTIONS_GUIDE);
  }
};

const attachCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sessionId = ctx.args.positional(1);
  const role = ctx.args.flag('role') ?? (sessionId === undefined ? 'coordinator' : 'participant');
  const name = ctx.args.flag('name');
  const rootId = ctx.args.flag('root');
  const parentId = ctx.args.flag('parent');
  const parentSessionId =
    parentId === undefined && !isParticipantEnv() ? process.env['DIRIJEN_SESSION_ID'] : undefined;
  const cwd = ctx.args.flag('cwd') ?? process.cwd();
  const explicitSettle = ctx.args.has('explicit-settle');

  const participant = await client.call<Participant>('participants.attach', {
    ...(sessionId !== undefined ? { sessionId } : {}),
    cwd,
    role,
    ...(name !== undefined ? { name } : {}),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(explicitSettle ? { autoSettle: 'explicit_only' } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, participant);
  ctx.out(`attached ${participant.id} root=${participant.rootId} address=${participant.address}`);
};

const cancelCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  if (!participantId) throw new Error('usage: dirijen agent cancel <participantId|name> [--cascade]');
  const reason = ctx.args.flag('reason');
  const cascade = ctx.args.has('cascade');
  const updated = await client.call<Participant>('participants.cancel', {
    participantId,
    ...(reason !== undefined ? { reason } : {}),
    cascade,
  });
  if (ctx.args.has('json')) return printJson(ctx, updated);
  ctx.out(`cancelled ${updated.id} state=${updated.state}`);
};

const progressCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const body = restPositionals(ctx, 1).join(' ');
  if (body.trim() === '') throw new Error('usage: dirijen agent progress "<one-line>"');
  const msg = await client.call<CoordMessage>('participants.progress', { body });
  if (ctx.args.has('json')) return printJson(ctx, msg);
  ctx.out(`progress ${msg.id}`);
};

const reportCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const outcome = ctx.args.flag('outcome');
  const summary = ctx.args.flag('summary');
  if (!outcome || !summary) {
    throw new Error('usage: dirijen agent report --outcome succeeded|failed|blocked --summary "<result>"');
  }
  const artifactFlags = ctx.args.all('artifact');
  const artifacts: ParticipantArtifact[] = [];
  for (const raw of artifactFlags) {
    const eq = raw.indexOf('=');
    if (eq <= 0 || raw.slice(0, eq).trim() === '' || raw.slice(eq + 1).trim() === '') {
      throw new Error(`invalid --artifact '${raw}' (expected label=path)`);
    }
    artifacts.push({ label: raw.slice(0, eq).trim(), path: raw.slice(eq + 1).trim() });
  }
  const participant = await client.call<Participant>('participants.report', {
    outcome,
    summary,
    ...(artifacts.length > 0 ? { artifacts } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, participant);
  ctx.out(`reported ${participant.id} state=${participant.state}`);
};

const events: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const afterSeq = parseNonNegativeInt(ctx.args.flag('after-seq'), 'after-seq');
  const rootId = ctx.args.flag('root');
  const types = parseListFlag(ctx, 'types');
  const subjectId = ctx.args.flag('subject');
  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const result = await client.call<EventReadResult>('events.read', {
    ...(afterSeq !== undefined ? { afterSeq } : {}),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, result);
  for (const event of result.events) printEventLine(ctx, event);
};

const wait: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const afterSeq = parseNonNegativeInt(ctx.args.flag('after-seq'), 'after-seq') ?? 0;
  const envRoot = process.env['DIRIJEN_AGENT_ROOT']?.trim();
  const rootId = ctx.args.flag('root') ?? (envRoot !== undefined && envRoot !== '' ? envRoot : undefined);
  const types = parseListFlag(ctx, 'types');
  const subjectId = ctx.args.flag('subject');
  const subjectIds = parseListFlag(ctx, 'subjects');
  const mode = ctx.args.flag('mode');
  const timeoutMs = parseTimeoutMs(ctx, 300);
  const result = await client.call<WaitResult>('wait', {
    afterSeq,
    ...(rootId !== undefined ? { rootId } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    ...(subjectIds !== undefined ? { subjectIds } : {}),
    ...(mode !== undefined ? { mode } : {}),
    timeoutMs,
  });
  if (ctx.args.has('json')) {
    printJson(ctx, result);
  } else {
    for (const event of result.events) printEventLine(ctx, event);
    if (!result.settled) ctx.out('timeout');
  }
  if (!result.settled) process.exitCode = 3;
};

const send: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const toFlag = ctx.args.flag('to');
  const words = restPositionals(ctx, 1);
  const to = toFlag ?? words[0];
  const body = (toFlag !== undefined ? words : words.slice(1)).join(' ');
  if (to === undefined || body.trim() === '') {
    throw new Error('usage: dirijen agent send [<to>] "<text>"');
  }
  const kind = ctx.args.flag('kind') ?? 'instruction';
  const threadId = ctx.args.flag('thread');
  const options = parseListFlag(ctx, 'options');
  const wake = !ctx.args.has('no-wake');
  const onBusy = ctx.args.has('steer') ? 'steer' : 'queue';
  const idempotencyKey = ctx.args.flag('idempotency-key');
  const meta = parseJsonObjectFlag(ctx, 'meta');
  const message = await client.call<CoordMessage>('messages.send', {
    to,
    kind,
    body,
    wake,
    onBusy,
    ...(threadId !== undefined ? { threadId } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(meta !== undefined ? { meta } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, message);
  ctx.out(`sent ${message.id}`);
};

const ask: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const question = restPositionals(ctx, 1).join(' ');
  if (question.trim() === '') throw new Error('usage: dirijen agent ask "<question>"');
  const to = ctx.args.flag('to') ?? 'parent';
  const options = parseListFlag(ctx, 'options');
  const threadId = ctx.args.flag('thread');
  const message = await client.call<CoordMessage>('messages.send', {
    to,
    kind: 'question',
    body: question,
    ...(options !== undefined ? { options } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
  });
  if (ctx.args.has('no-wait')) {
    if (ctx.args.has('json')) return printJson(ctx, message);
    return ctx.out(`asked ${message.id}`);
  }
  const timeoutMs = parseTimeoutMs(ctx, 180);
  const answer = await client.call<CoordMessage | null>('messages.wait', {
    kind: ['answer'],
    replyToId: message.id,
    timeoutMs,
  });
  if (answer === null) {
    if (ctx.args.has('json')) printJson(ctx, null);
    process.exitCode = 3;
    return;
  }
  if (ctx.args.has('json')) return printJson(ctx, answer);
  const answerText = answer.answer ?? answer.body;
  ctx.out(`ANSWER: ${answerText}`);
  if (answer.body !== answerText) ctx.out(`DETAIL: ${answer.body}`);
};

const reply: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const messageId = ctx.args.positional(1);
  const answer = ctx.args.flag('answer');
  const option = ctx.args.flag('option');
  if (messageId === undefined || (answer === undefined && option === undefined)) {
    throw new Error('usage: dirijen agent reply <messageId> (--answer "<text>" | --option <id>)');
  }
  const detail = ctx.args.flag('detail');
  const message = await client.call<CoordMessage>('messages.reply', {
    messageId,
    ...(answer !== undefined ? { answer } : {}),
    ...(option !== undefined ? { option } : {}),
    ...(detail !== undefined ? { detail } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, message);
  ctx.out(`replied ${message.replyToId ?? message.id}`);
};

const inbox: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const threadId = ctx.args.flag('thread');
  if (ctx.args.has('wait')) {
    const timeoutMs = parseTimeoutMs(ctx, 180);
    const message = await client.call<CoordMessage | null>('messages.wait', {
      ...(threadId !== undefined ? { threadId } : {}),
      timeoutMs,
    });
    if (message === null) {
      if (ctx.args.has('json')) printJson(ctx, null);
      process.exitCode = 3;
      return;
    }
    if (ctx.args.has('json')) return printJson(ctx, message);
    return printMessageLine(ctx, message);
  }
  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const unread = ctx.args.has('unread');
  const messages = await client.call<CoordMessage[]>('messages.inbox', {
    ...(unread ? { status: ['pending'], markDelivered: !ctx.args.has('no-ack') } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, messages);
  for (const message of messages) printMessageLine(ctx, message);
};

const status: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const rootId = ctx.args.flag('root');
  const roleFilter = ctx.args.flag('role');
  const stateFilter = ctx.args.flag('state');
  const result = await client.call<{
    headSeq: number;
    participants: Participant[];
    pendingQuestions?: CoordMessage[];
  }>('coord.status', {
    ...(rootId !== undefined ? { rootId } : {}),
    ...(roleFilter !== undefined ? { role: roleFilter } : {}),
    ...(stateFilter !== undefined ? { state: stateFilter } : {}),
  });
  const filter = ctx.args.positional(1);
  const participants =
    filter !== undefined
      ? result.participants.filter((p) => p.id === filter || p.name === filter)
      : result.participants;
  if (ctx.args.has('json')) return printJson(ctx, { ...result, participants });
  const pendingCount = result.pendingQuestions?.length ?? 0;
  ctx.out(`headSeq: ${result.headSeq} pendingQuestions: ${pendingCount}`);
  for (const message of result.pendingQuestions ?? []) {
    ctx.out(`pending ${message.id} ${message.kind} ${message.from} -> ${message.to}: ${message.body}`);
    printPendingAskHint(ctx, message);
  }
  for (const p of participants) {
    const profilePart = p.profileId ? ` profile=${p.profileId}` : '';
    const modelPart = p.model !== null ? ` ${p.adapterId}:${p.model}` : '';
    const costPart = p.costTier ? ` cost=${p.costTier}` : '';
    const namePart = p.name ? ` (${p.name})` : '';
    const reportPart = p.report ? ` report=${p.report.outcome}:${p.report.summary}` : '';
    ctx.out(
      `${p.id}${namePart} ${p.role} ${p.state}${profilePart}${modelPart}${costPart} turns=${p.turnCount} ${p.address}${p.parentId !== null ? ` parent=${p.parentId}` : ''}${reportPart}`,
    );
  }
};

const diffCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  if (!participantId) throw new Error('usage: dirijen agent diff <participantId|name> [--stat]');
  const stat = ctx.args.has('stat');
  const result = await client.call<{ stat: string; patch: string; untracked: readonly string[] }>(
    'workspace.diff',
    { participantId, stat },
  );
  if (ctx.args.has('json')) return printJson(ctx, result);
  if (result.stat) ctx.out(result.stat);
  if (!stat && result.patch) ctx.out(result.patch);
  if (result.untracked.length > 0) {
    ctx.out(`untracked: ${result.untracked.join(', ')}`);
  }
};

const integrateCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  const strategy = ctx.args.flag('strategy');
  if (!participantId || !strategy) {
    throw new Error(
      'usage: dirijen agent integrate <participantId|name> --strategy merge|patch|cherry-pick|discard',
    );
  }
  const result = await client.call<{ status: string; dryRun?: boolean; message?: string }>(
    'workspace.integrate',
    {
      participantId,
      strategy,
      dryRun: ctx.args.has('dry-run'),
      keepConflict: ctx.args.has('keep-conflict'),
      keepWorktree: ctx.args.has('keep-worktree'),
    },
  );
  if (ctx.args.has('json')) return printJson(ctx, result);
  ctx.out(
    `${result.status}${result.dryRun ? ' (dry-run)' : ''}${result.message ? `: ${result.message}` : ''}`,
  );
};

const daemon: AgentCommand = async (ctx) => {
  const stateDir = stateDirFor(ctx);
  if (ctx.args.has('status')) {
    const descriptor = readCoordHostDescriptor(stateDir);
    if (descriptor === null) {
      if (ctx.args.has('json')) return printJson(ctx, null);
      return ctx.out('no coordination host');
    }
    if (ctx.args.has('json')) return printJson(ctx, descriptor);
    return ctx.out(
      `${descriptor.pid} ${descriptor.mode} ${descriptor.transport} ${descriptor.endpoint} started=${new Date(descriptor.startedAt).toISOString()}`,
    );
  }
  if (ctx.args.has('stop')) {
    const descriptor: CoordHostDescriptor | null = readCoordHostDescriptor(stateDir);
    if (descriptor === null || !isPidAlive(descriptor.pid)) {
      if (ctx.args.has('json')) return printJson(ctx, { stopped: false });
      return ctx.out('no coordination host');
    }
    process.kill(descriptor.pid, 'SIGTERM');
    if (ctx.args.has('json')) return printJson(ctx, { stopped: true, pid: descriptor.pid });
    return ctx.out(`stopped ${descriptor.pid}`);
  }

  const idleTtlSeconds = parseNonNegativeInt(ctx.args.flag('idle-ttl'), 'idle-ttl') ?? 300;
  const loadedWrappers = (await ctx.loadWrappers?.()) ?? ctx.wrappers;
  const discoveredAdapters =
    ctx.wrappers !== undefined
      ? []
      : await loadReadOnlyAdapters({
          explicitSpecifiers: wrapperSpecifiers(ctx.args.all('adapter'), process.env['DIRIJEN_ADAPTERS']),
          cwd: process.cwd(),
        });
  const adapterMap = new Map((loadedWrappers?.adapters ?? []).map((a) => [a.id, a]));
  for (const a of discoveredAdapters) {
    if (!adapterMap.has(a.id)) adapterMap.set(a.id, a);
  }
  const adapters = [...adapterMap.values()];

  let serviceRef: CoordService | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    ...(adapters.length > 0 ? { adapters } : {}),
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  serviceRef = service;
  await service.reconcileOnBoot();

  let host: Awaited<ReturnType<typeof startCoordHost>> | null = null;
  let shutdownResolve: (() => void) | null = null;
  const triggerShutdown = (): void => {
    shutdownResolve?.();
  };

  try {
    host = await startCoordHost({
      service,
      stateDir,
      mode: 'daemon',
      cwd: process.cwd(),
      ...(idleTtlSeconds > 0 ? { idleTtlMs: idleTtlSeconds * 1000, onIdle: triggerShutdown } : {}),
    });
    if (ctx.args.has('json')) {
      printJson(ctx, host.descriptor);
    } else {
      ctx.out(`listening ${host.descriptor.endpoint} pid=${host.descriptor.pid}`);
    }
    await new Promise<void>((done) => {
      shutdownResolve = done;
      process.once('SIGTERM', done);
      process.once('SIGINT', done);
    });
  } finally {
    if (host !== null) await host.close();
    await service.close();
    await dirijen.close();
  }
};

const runCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'list';
  if (sub === 'create') {
    const cwd = ctx.args.flag('cwd') ?? process.cwd();
    const kind = ctx.args.flag('run-kind') ?? ctx.args.flag('kind');
    const title = ctx.args.flag('title');
    const meta = parseJsonObjectFlag(ctx, 'meta');
    const run = await client.call<CoordRun>('runs.create', {
      cwd,
      ...(kind !== undefined ? { kind } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, run);
    return ctx.out(`run ${run.id} cwd=${run.cwd}${run.kind ? ` kind=${run.kind}` : ''} state=${run.state}`);
  }
  if (sub === 'get') {
    const id = ctx.args.positional(2) ?? ctx.args.flag('root');
    const run = await client.call<CoordRun | null>('runs.get', id !== undefined ? { id } : {});
    if (ctx.args.has('json')) return printJson(ctx, run);
    if (!run) return ctx.out('run not found');
    return ctx.out(`${run.id} state=${run.state} cwd=${run.cwd}${run.kind ? ` kind=${run.kind}` : ''}`);
  }
  if (sub === 'close') {
    const id = ctx.args.positional(2) ?? ctx.args.flag('root');
    const state = ctx.args.flag('state') ?? 'completed';
    const run = await client.call<CoordRun>('runs.close', {
      ...(id !== undefined ? { id } : {}),
      state,
    });
    if (ctx.args.has('json')) return printJson(ctx, run);
    return ctx.out(`closed ${run.id} state=${run.state}`);
  }
  if (sub !== 'list') {
    throw new Error(`unknown run subcommand '${sub}' (expected create|get|close|list)`);
  }
  const cwd = ctx.args.flag('cwd');
  const kind = ctx.args.flag('run-kind') ?? ctx.args.flag('kind');
  const state = ctx.args.flag('state');
  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const runs = await client.call<CoordRun[]>('runs.list', {
    ...(cwd !== undefined ? { cwd } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, runs);
  for (const run of runs) {
    ctx.out(`${run.id} ${run.state} ${run.kind ?? 'run'} ${run.cwd}${run.title ? ` (${run.title})` : ''}`);
  }
};

const eventCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1);
  if (sub !== 'emit') {
    throw new Error(
      "usage: dirijen agent event emit <recipe.type> [--data '<json>'] [--root <id>] [--subject <id>]",
    );
  }
  const type = ctx.args.positional(2);
  if (!type) {
    throw new Error("usage: dirijen agent event emit <recipe.type> [--data '<json>']");
  }
  const rootId = ctx.args.flag('root');
  const subjectId = ctx.args.flag('subject');
  const data = parseJsonObjectFlag(ctx, 'data') ?? {};
  const ev = await client.call<CoordEvent>('events.append', {
    type,
    ...(rootId !== undefined ? { rootId } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    data,
  });
  if (ctx.args.has('json')) return printJson(ctx, ev);
  printEventLine(ctx, ev);
};

const stateCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'list';
  const rootId = ctx.args.flag('root');

  const parseJsonValue = (raw: string | undefined): unknown => {
    if (raw === undefined) throw new CoordError('INVALID_STATE', 'missing --value <json>');
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new CoordError('INVALID_STATE', `invalid JSON for --value: ${errorMessage(error)}`);
    }
  };

  if (sub === 'get') {
    const key = ctx.args.positional(2);
    if (!key) throw new Error('usage: dirijen agent state get <key> [--root <id>] [--json]');
    const entry = await client.call<CoordStateEntry | null>('state.get', {
      key,
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, entry);
    if (!entry) return ctx.out('null');
    return ctx.out(`${entry.key} (v${entry.version}) = ${JSON.stringify(entry.value)}`);
  }

  if (sub === 'put' || sub === 'cas') {
    const key = ctx.args.positional(2);
    const rawValue = ctx.args.flag('value');
    if (!key || rawValue === undefined) {
      throw new Error(
        `usage: dirijen agent state ${sub} <key> --value '<json>'${sub === 'cas' ? ' (--create | --expected-version <n>)' : ''}`,
      );
    }
    const expectedVersion = ctx.args.has('create')
      ? 0
      : parseNonNegativeInt(ctx.args.flag('expected-version'), 'expected-version');
    if (sub === 'cas' && expectedVersion === undefined) {
      throw new Error('dirijen agent state cas requires --create or --expected-version <n>');
    }
    const entry = await client.call<CoordStateEntry>('state.put', {
      key,
      value: parseJsonValue(rawValue),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, entry);
    return ctx.out(`${entry.key} v${entry.version}`);
  }

  if (sub === 'delete') {
    const key = ctx.args.positional(2);
    if (!key) throw new Error('usage: dirijen agent state delete <key> [--expected-version <n>]');
    const expectedVersion = parseNonNegativeInt(ctx.args.flag('expected-version'), 'expected-version');
    const res = await client.call<{ deleted: boolean }>('state.delete', {
      key,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(rootId !== undefined ? { rootId } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, res);
    return ctx.out(res.deleted ? `deleted ${key}` : `key '${key}' not found`);
  }

  if (sub !== 'list') {
    throw new Error(`unknown state subcommand '${sub}' (expected get|put|cas|delete|list)`);
  }
  const prefix = ctx.args.flag('prefix');
  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const entries = await client.call<CoordStateEntry[]>('state.list', {
    ...(rootId !== undefined ? { rootId } : {}),
    ...(prefix !== undefined ? { prefix } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, entries);
  for (const e of entries) {
    ctx.out(`${e.key} (v${e.version} by ${e.updatedBy}) = ${JSON.stringify(e.value)}`);
  }
};

const channelCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'read';
  const name = ctx.args.positional(2);
  if (!name) {
    throw new Error('usage: dirijen agent channel <post|read> <channel-name> ...');
  }
  const to = channelAddress(name);
  const threadId = ctx.args.flag('thread');

  if (sub === 'post') {
    const body = restPositionals(ctx, 3).join(' ');
    if (body.trim() === '') {
      throw new Error('usage: dirijen agent channel post <name> "<text>"');
    }
    const kind = ctx.args.flag('kind') ?? 'notice';
    const meta = parseJsonObjectFlag(ctx, 'meta');
    const msg = await client.call<CoordMessage>('messages.send', {
      to,
      kind,
      body,
      wake: false,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, msg);
    return ctx.out(`posted ${msg.id} -> ${to}`);
  }

  if (sub !== 'read') {
    throw new Error(`unknown channel subcommand '${sub}' (expected post|read)`);
  }
  const afterSeq = parseNonNegativeInt(ctx.args.flag('after-seq'), 'after-seq');
  if (ctx.args.has('wait')) {
    const timeoutMs = parseTimeoutMs(ctx, 180);
    const msg = await client.call<CoordMessage | null>('messages.wait', {
      to,
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      timeoutMs,
    });
    if (msg === null) {
      if (ctx.args.has('json')) printJson(ctx, null);
      process.exitCode = 3;
      return;
    }
    if (ctx.args.has('json')) return printJson(ctx, msg);
    return printMessageLine(ctx, msg);
  }

  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const messages = await client.call<CoordMessage[]>('messages.inbox', {
    to,
    ...(afterSeq !== undefined ? { afterSeq } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, messages);
  for (const m of messages) printMessageLine(ctx, m);
};

export const AGENT_COMMANDS: Readonly<Record<string, AgentCommand>> = {
  guide,
  run: runCmd,
  state: stateCmd,
  channel: channelCmd,
  catalog,
  spawn: spawnCmd,
  attach: attachCmd,
  cancel: cancelCmd,
  progress: progressCmd,
  report: reportCmd,
  event: eventCmd,
  events,
  wait,
  send,
  ask,
  reply,
  inbox,
  status,
  diff: diffCmd,
  integrate: integrateCmd,
  daemon,
};

export async function dispatchAgentCommand(ctx: CliContext): Promise<void> {
  const name = ctx.args.positional(0);
  if (name === undefined || name === 'help' || !Object.hasOwn(AGENT_COMMANDS, name)) {
    if (name !== undefined && name !== 'help') {
      ctx.out(`unknown agent subcommand '${name}'`);
    }
    ctx.out(AGENT_HELP);
    return;
  }
  const command = AGENT_COMMANDS[name];
  if (command === undefined) return;
  try {
    await command(ctx);
  } catch (error) {
    if (error instanceof CoordError) {
      process.stderr.write(`dirijen: ${error.message}\n`);
      process.exitCode = exitCodeFor(error);
      return;
    }
    throw error;
  }
}
