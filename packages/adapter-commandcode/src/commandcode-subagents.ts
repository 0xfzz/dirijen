/**
 * Command Code subagent lifetimes over ACP.
 *
 * Command Code runs subagents through the `agent` tool (foreground, or
 * background with `run_in_background`) and collects background results through
 * `agent_output`. Its ACP server translates the tool calls and relays
 * `subagent_progress` as content-only `tool_call_update` frames, but it does
 * not translate its own `subagent_start` / `subagent_stop` agent events. This
 * mapper reconstructs the lifetime from the tool-call frames Command Code does
 * send: a spawn's tool call opens the child, a background launch result supplies
 * its native `agent_id`, and a completed `agent_output` closes it.
 *
 * Built once per ACP process (`markersFor`) so the spawn/output pairing maps
 * stay process-local and die with the session.
 */
import type { UpdateMarker } from '@dirijen/acp';
import { obj, str } from '@dirijen/harness-kit';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { textFromUpdate } from './commandcode-frames.ts';

type SubagentStatus = 'ok' | 'failed' | 'cancelled';
type OutputAction = 'wait' | 'status' | 'kill';

interface Spawn {
  toolCallId: string;
  title?: string;
  background: boolean;
  /** The Dirijen agentId emitted in `subagent.started` (undefined until started). */
  agentId?: string;
  /** Command Code's own background agent id, once the launch result names it. */
  nativeId?: string;
  announced: boolean;
}

interface OutputCall {
  toolCallId: string;
  agentId?: string;
  action: OutputAction;
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled', 'declined', 'rejected']);

/** `formatBackgroundLaunch` in Command Code prefixes these exact phrases. */
const BACKGROUND_LAUNCH_PREFIX =
  /^(?:Background agent launched\.|The user moved this agent to the background\.)/;
const AGENT_ID_LINE = /^agent_id:\s*(\S+)\s*$/m;
const STATUS_LINE = /^status:\s*(\S+)\s*$/m;

function isAgentSpawnFrame(title: string | undefined, input: Record<string, unknown> | undefined): boolean {
  if (!input) return false;
  if (typeof input['prompt'] !== 'string' || typeof input['description'] !== 'string') return false;
  const lower = title?.toLowerCase();
  return (
    lower === 'agent' ||
    typeof input['subagent_type'] === 'string' ||
    typeof input['run_in_background'] === 'boolean'
  );
}

function isAgentOutputFrame(title: string | undefined): boolean {
  return title?.toLowerCase() === 'agent_output';
}

function outputAction(raw: unknown): OutputAction {
  if (raw === 'status' || raw === 'kill') return raw;
  return 'wait';
}

function outputTitle(action: OutputAction, agentId: string | undefined, spawn: Spawn | undefined): string {
  if (agentId === undefined) return 'List background agents';
  const verb =
    action === 'kill' ? 'Stop subagent' : action === 'status' ? 'Check subagent' : 'Wait for subagent';
  return spawn?.title !== undefined ? `${verb}: ${spawn.title}` : `${verb} ${agentId}`;
}

function subagentStatusFromTool(status: string): SubagentStatus {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'failed';
  return 'cancelled';
}

/**
 * The outcome an `agent_output` result reports, or `undefined` while the child
 * is still running (a `status` peek, an interrupted `wait`, or auto-delivery).
 */
function outputResultStatus(
  action: OutputAction,
  toolStatus: string,
  text: string | undefined,
): SubagentStatus | undefined {
  const trimmed = (text ?? '').trim();
  const native = STATUS_LINE.exec(text ?? '')?.[1];
  if (native !== undefined) {
    if (native === 'completed') return 'ok';
    if (native === 'failed') return 'failed';
    if (native === 'killed' || native === 'cancelled' || native === 'canceled') return 'cancelled';
    return undefined;
  }
  if (/^Wait cancelled;/.test(trimmed) || /still running in the background/i.test(trimmed)) {
    return undefined;
  }
  if (/^Kill signal sent to\b/.test(trimmed)) return 'cancelled';
  if (toolStatus === 'failed') return 'failed';
  if (
    toolStatus === 'declined' ||
    toolStatus === 'cancelled' ||
    toolStatus === 'canceled' ||
    toolStatus === 'rejected'
  ) {
    return 'cancelled';
  }
  if (action === 'status') return undefined;
  if (action === 'kill') return 'cancelled';
  return 'ok';
}

export function createCommandCodeSubagentMarker(): UpdateMarker {
  const spawnsByTool = new Map<string, Spawn>();
  const spawnsByAgent = new Map<string, Spawn>();
  const outputsByTool = new Map<string, OutputCall>();

  const bind = (spawn: Spawn, agentId: string): void => {
    spawn.nativeId = agentId;
    spawnsByAgent.set(agentId, spawn);
  };

  const forget = (spawn: Spawn): void => {
    spawnsByTool.delete(spawn.toolCallId);
    if (spawn.agentId !== undefined) spawnsByAgent.delete(spawn.agentId);
    if (spawn.nativeId !== undefined) spawnsByAgent.delete(spawn.nativeId);
  };

  const ensureStarted = (spawn: Spawn, fallbackId: string): AgentEvent | undefined => {
    if (spawn.agentId === undefined) {
      spawn.agentId = fallbackId;
      spawnsByAgent.set(fallbackId, spawn);
    }
    if (spawn.announced) return undefined;
    spawn.announced = true;
    return {
      type: 'subagent.started',
      agentId: spawn.agentId,
      parentToolId: spawn.toolCallId,
      ...(spawn.title !== undefined ? { title: spawn.title } : {}),
    };
  };

  const finishSpawn = (spawn: Spawn, status: string, text: string | undefined): AgentEvent[] => {
    const events: AgentEvent[] = [];
    const trimmed = (text ?? '').trim();
    const backgroundLaunch = BACKGROUND_LAUNCH_PREFIX.test(trimmed) && AGENT_ID_LINE.test(text ?? '');
    const nativeId = backgroundLaunch ? AGENT_ID_LINE.exec(text ?? '')?.[1] : undefined;
    if (nativeId !== undefined && nativeId !== '') bind(spawn, nativeId);

    const startEvent = ensureStarted(
      spawn,
      nativeId !== undefined && nativeId !== '' ? nativeId : spawn.toolCallId,
    );
    if (startEvent) events.push(startEvent);

    // A background launch completes the SPAWN TOOL, not the child: the child
    // keeps running until `agent_output` sees it settle (or the turn closes it).
    if (backgroundLaunch) return events;
    events.push({
      type: 'subagent.finished',
      agentId: spawn.agentId ?? spawn.toolCallId,
      status: subagentStatusFromTool(status),
    });
    forget(spawn);
    return events;
  };

  const finishOutput = (output: OutputCall, status: string, text: string | undefined): AgentEvent[] => {
    if (output.agentId === undefined) return [];
    const spawn = spawnsByAgent.get(output.agentId);
    if (!spawn) return [];
    const resultStatus = outputResultStatus(output.action, status, text);
    if (resultStatus === undefined) return [];
    forget(spawn);
    return [
      {
        type: 'subagent.finished',
        agentId: spawn.agentId ?? output.agentId,
        status: resultStatus,
      },
    ];
  };

  return (update) => {
    const kind = str(update['sessionUpdate']);
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return null;
    const toolCallId = str(update['toolCallId']);
    if (!toolCallId) return null;
    const title = str(update['title']);
    const input = obj(update['rawInput']);

    if (kind === 'tool_call') {
      const status = str(update['status']);
      const terminal = status !== undefined && TERMINAL_STATUSES.has(status);
      // Correlation belongs to one tool-call generation. A replacement owns
      // the id immediately, while healthy detached children on other ids live on.
      const previousSpawn = spawnsByTool.get(toolCallId);
      if (previousSpawn) forget(previousSpawn);
      outputsByTool.delete(toolCallId);
      if (isAgentSpawnFrame(title, input)) {
        const description = str(input?.['description']);
        const background = input?.['run_in_background'] === true;
        const spawn: Spawn = {
          toolCallId,
          background,
          announced: false,
          ...(description !== undefined ? { title: description } : {}),
        };
        spawnsByTool.set(toolCallId, spawn);
        if (terminal) return finishSpawn(spawn, status, textFromUpdate(update));
        if (background) return [];
        const start = ensureStarted(spawn, toolCallId);
        return start ? [start] : [];
      }
      if (!isAgentOutputFrame(title)) return null;
      const agentId = str(input?.['agent_id']);
      const action = outputAction(input?.['action']);
      const output: OutputCall = {
        toolCallId,
        ...(agentId !== undefined ? { agentId } : {}),
        action,
      };
      const spawn = agentId !== undefined ? spawnsByAgent.get(agentId) : undefined;
      const events: AgentEvent[] = [
        {
          type: 'tool.call',
          id: toolCallId,
          name: 'agent_output',
          title: outputTitle(action, agentId, spawn),
          ...(input !== undefined ? { input } : {}),
          kind: 'other',
        },
      ];
      if (terminal) {
        events.push(...finishOutput(output, status, textFromUpdate(update)));
      } else {
        outputsByTool.set(toolCallId, output);
      }
      return events;
    }

    const status = str(update['status']);
    const terminal = status !== undefined && TERMINAL_STATUSES.has(status);
    const spawn = spawnsByTool.get(toolCallId);
    if (spawn) {
      if (!terminal) {
        const description = str(input?.['description']);
        if (spawn.title === undefined && description !== undefined) spawn.title = description;
        return null;
      }
      return finishSpawn(spawn, status, textFromUpdate(update));
    }
    const output = outputsByTool.get(toolCallId);
    if (output) {
      if (!terminal) return null;
      outputsByTool.delete(toolCallId);
      return finishOutput(output, status, textFromUpdate(update));
    }
    return null;
  };
}
