/**
 * Built-in DisplayAdapter translators for Wave 2+ coordination domains
 * (`coordination.run`, `coordination.state`, `coordination.channel`, `coordination.workspace`).
 *
 * Keeps default rendering uniform via `DisplayUnit` so plugins can intercept or
 * replace any card via `sdk.display.registerTranslator(...)`.
 */

import { channelSlug } from '@dirijen/web-sdk';
import type {
  CoordChannelSummaryDto,
  CoordRunDto,
  CoordStateEntryDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import type { DisplayTranslator } from '@dirijen/web-sdk/display';

function summarizeStateValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value.length > 80 ? `${value.slice(0, 79)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const encoded = JSON.stringify(value);
    return encoded.length > 80 ? `${encoded.slice(0, 79)}…` : encoded;
  } catch {
    return '[value]';
  }
}

const RUN_STATE_TONE: Readonly<Record<string, 'info' | 'success' | 'danger'>> = {
  active: 'info',
  completed: 'success',
  failed: 'danger',
  cancelled: 'danger',
};

export const coordinationDisplayTranslators: readonly DisplayTranslator[] = [
  {
    id: 'builtin:coordination-run',
    pluginId: 'builtin',
    priority: 0,
    domains: ['coordination.run'],
    translate(input) {
      if (input.surface === 'inspector') return null;
      const run = input.payload as Partial<CoordRunDto> | null | undefined;
      if (!run || typeof run.id !== 'string') return null;
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: run.title?.trim() || (run.kind ? `${run.kind} run` : 'Coordination run'),
        ...(run.kind !== undefined ? { subtitle: `${run.kind} run` } : {}),
        badge: {
          label: run.state ?? 'active',
          tone: RUN_STATE_TONE[run.state ?? 'active'] ?? 'danger',
        },
        body: {
          type: 'facts',
          items: [
            { label: 'Run', value: run.id },
            { label: 'Folder', value: run.cwd ?? '—' },
          ],
        },
      };
    },
  },
  {
    id: 'builtin:coordination-state',
    pluginId: 'builtin',
    priority: 0,
    domains: ['coordination.state'],
    translate(input) {
      if (input.surface === 'inspector') return null;
      const entry = input.payload as Partial<CoordStateEntryDto> | null | undefined;
      if (!entry || typeof entry.key !== 'string') return null;
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: entry.key,
        badge: { label: `v${entry.version ?? 1}`, tone: 'neutral' },
        body: {
          type: 'text',
          text: summarizeStateValue(entry.value),
          mono: true,
        },
      };
    },
  },
  {
    id: 'builtin:coordination-channel',
    pluginId: 'builtin',
    priority: 0,
    domains: ['coordination.channel'],
    translate(input) {
      if (input.surface === 'inspector') return null;
      const channel = input.payload as Partial<CoordChannelSummaryDto> | null | undefined;
      if (!channel || typeof channel.address !== 'string') return null;
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: `#${channel.slug ?? channelSlug(channel.address)}`,
        badge: { label: `${channel.messageCount ?? 0} msgs`, tone: 'info' },
        body: {
          type: 'text',
          text: `${channel.participants?.length ?? 0} participants`,
        },
      };
    },
  },
  {
    id: 'builtin:coordination-workspace',
    pluginId: 'builtin',
    priority: 0,
    domains: ['coordination.workspace'],
    translate(input) {
      if (input.surface === 'inspector') return null;
      const ws = input.payload as Partial<CoordWorkspaceDto> | null | undefined;
      if (!ws || typeof ws.branch !== 'string') return null;
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        body: {
          type: 'facts',
          items: [
            { label: 'Branch', value: ws.branch },
            { label: 'Path', value: ws.worktreePath ?? '—' },
            { label: 'Base', value: ws.baseRef ?? ws.baseCommit?.slice(0, 8) ?? '—' },
          ],
        },
      };
    },
  },
];
