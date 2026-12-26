/**
 * Pure setup helpers for a Pi RPC session: launch argv composition, command
 * catalog merging, thinking-level parsing, and initial announcement events.
 */
import { isRecord, str } from '@dirijen/harness-kit';
import type { AgentEvent, Command, SessionLaunch } from '@dirijen/protocol/adapter';
import { validCommands } from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';
import { type PiEventState, thinkingOptions } from './pi-events.ts';
import type { PiModelRef } from './pi-models.ts';
import { PI_SESSION_MCP_EXTENSION_PATH, piSessionMcpEntries } from './pi-session-mcp.ts';

export function buildLaunchArgv(baseArgv: readonly string[], launch: SessionLaunch): string[] {
  const argv = [...baseArgv];
  if (launch.fork) {
    argv.push(PI_DESCRIPTOR.launchFlags.fork, launch.fork);
  } else if (launch.resume) {
    argv.push(PI_DESCRIPTOR.launchFlags.resume, launch.resume);
  }
  if (launch.model) {
    argv.push(PI_DESCRIPTOR.launchFlags.model, launch.model);
  }
  if (launch.permissionMode === 'bypass' && !argv.includes(PI_DESCRIPTOR.launchFlags.approve)) {
    argv.push(PI_DESCRIPTOR.launchFlags.approve);
  }
  if (piSessionMcpEntries(launch.mcpServers).length > 0) {
    argv.push(PI_DESCRIPTOR.launchFlags.extension, PI_SESSION_MCP_EXTENSION_PATH);
  }
  return argv;
}

export function buildCommands(commandsData: Record<string, unknown>): Command[] {
  const rawCommandsList = Array.isArray(commandsData['commands']) ? commandsData['commands'] : [];
  const discovered = validCommands(
    rawCommandsList
      .filter(isRecord)
      .map((cmd) => ({
        name: str(cmd['name']) ?? '',
        description: str(cmd['description']) ?? '',
      }))
      .filter((cmd) => cmd.name !== ''),
  );
  // Pi's RPC `get_commands` omits built-in TUI commands like `/compact`; expose
  // `/compact` here so both the `/` menu and `sessions.compact()` can run it.
  return discovered.some((cmd) => cmd.name === 'compact')
    ? discovered
    : [
        {
          name: 'compact',
          description: 'Compact conversation context to reduce token usage',
          input: { hint: 'optional custom instructions' },
        },
        ...discovered,
      ];
}

export function parseThinkingLevels(raw: unknown, fallback: string[]): string[] {
  return isRecord(raw) && Array.isArray(raw['levels'])
    ? raw['levels'].filter((lvl): lvl is string => typeof lvl === 'string')
    : fallback;
}

export interface PiInitialEventsInput {
  nativeId: string;
  cwd: string;
  currentModel: PiModelRef | null;
  modelCatalog: readonly PiModelRef[];
  commands: readonly Command[];
  eventState: PiEventState;
}

export function initialPiEvents(input: PiInitialEventsInput): AgentEvent[] {
  const { nativeId, cwd, currentModel, modelCatalog, commands, eventState } = input;
  const events: AgentEvent[] = [
    {
      type: 'session.started',
      sessionId: nativeId,
      cwd,
      ...(currentModel ? { model: currentModel.id } : {}),
      ...(modelCatalog.length > 0
        ? {
            availableModels: modelCatalog.map((m) => ({
              id: m.id,
              ...(m.name ? { name: m.name } : {}),
              ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
            })),
          }
        : {}),
    },
  ];
  if (commands.length > 0) {
    events.push({ type: 'commands', commands: [...commands] });
  }
  if (eventState.thinkingLevel) {
    events.push({
      type: 'config',
      options: thinkingOptions(eventState.thinkingLevel, eventState.availableThinkingLevels),
    });
  }
  if (eventState.contextWindow !== undefined) {
    events.push({ type: 'usage', contextWindow: eventState.contextWindow });
  }
  return events;
}
