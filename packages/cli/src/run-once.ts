import { createSessionSurface } from '@dirijen/coordination';
import { readJsonFile, resolveStateDir } from '@dirijen/platform';
import type { DirijenEvent, DirijenOptions, HarnessState, Message } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';

export interface RunOnce extends Pick<DirijenOptions, 'adapters' | 'stateDir'> {
  /** Must be one of the adapters passed in `adapters`. */
  adapterId: string;
  cwd: string;
  prompt: string;
  model?: string;
  permissionMode?: string;
  addDirs?: string[];
  signal?: AbortSignal;
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
  /** Auto-answer attention with a policy JSON file. */
  policyFile?: string;
  timeoutMs?: number;
}

export interface RunResult {
  sessionId: string;
  nativeId: string | null;
  text: string;
  stopReason: string;
  state: HarnessState;
  messages: Message[];
  events: DirijenEvent[];
}

/** Concatenate the assistant's text blocks from a projected transcript (ignoring subagents). */
export function assistantText(messages: readonly Message[]): string {
  return messages
    .filter((message) => message.role === 'assistant' && !message.agentId)
    .flatMap((message) => message.blocks)
    .filter((block): block is Extract<Message['blocks'][number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

/** Read a policy JSON file (either `[...]` or `{ "policy": [...] }`). */
export async function readPolicyRules(file: string): Promise<unknown[]> {
  const raw = await readJsonFile(file);
  const rules = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && 'policy' in raw && Array.isArray(raw.policy)
      ? raw.policy
      : undefined;
  if (!rules || rules.length === 0) {
    throw new Error(`${file}: expected a JSON array of rules, or { "policy": [...] }`);
  }
  return rules;
}

/** One-shot client convenience: create runtime, run one turn, collect output, close. */
export async function runOnce(opts: RunOnce): Promise<RunResult> {
  const stateDir = resolveStateDir({
    env: process.env,
    ...(opts.stateDir !== undefined ? { flag: opts.stateDir } : {}),
    cwd: process.cwd(),
  });
  const adapters = opts.adapters ?? [];
  const surface = createSessionSurface({
    stateDir,
    recallOnly: true,
    mcpAvailable: (session) =>
      adapters.some((adapter) => adapter.id === session.adapterId && adapter.capabilities.mcp === true),
  });
  const dirijen = await createDirijen({
    ...(opts.adapters !== undefined ? { adapters: opts.adapters } : {}),
    stateDir,
    interactive: false,
    onNoAnswer: opts.onNoAnswer ?? 'deny',
    sessionMcpServers: (session, adapter) => surface.mcpServers(session, adapter),
    sessionSkillPreload: (session) => surface.skillPreload(session),
  });

  try {
    if (opts.policyFile) dirijen.policy.add(await readPolicyRules(opts.policyFile));

    const session = await dirijen.sessions.create({
      adapterId: opts.adapterId,
      cwd: opts.cwd,
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
      ...(opts.addDirs !== undefined ? { addDirs: opts.addDirs } : {}),
      onNoAnswer: opts.onNoAnswer ?? 'deny',
    });

    const turn = await dirijen.sessions.prompt(session.id, opts.prompt, {
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      interactive: false,
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    });

    const messages = await dirijen.sessions.messages(session.id);
    const finished = await dirijen.sessions.get(session.id);

    return {
      sessionId: session.id,
      nativeId: finished.nativeId,
      text: assistantText(messages) || turn.text,
      stopReason: turn.stopReason ?? 'unknown',
      state: finished.state,
      messages,
      events: await dirijen.events.agentHistory({ sessionId: session.id }),
    };
  } finally {
    await dirijen.close();
  }
}
