/**
 * Built-in DisplayAdapter translators for Wave 2+ coordination domains
 * (`coordination.run`, `coordination.state`, `coordination.channel`, `coordination.workspace`).
 *
 * Keeps default rendering uniform via `DisplayUnit` so plugins can intercept or
 * replace any card via `sdk.display.registerTranslator(...)`.
 */

import type {
  CoordChannelSummaryDto,
  CoordRunDto,
  CoordStateEntryDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import type { DisplayTranslator } from '@dirijen/web-sdk/display';
import {
  coordinationChannelBadgeLabel,
  coordinationChannelClaimed,
  coordinationChannelTitle,
  coordinationRunClaimed,
  coordinationRunView,
  coordinationStateClaimed,
  coordinationWorkspaceBase,
  coordinationWorkspaceClaimed,
  summarizeCoordinationState,
} from './logic.ts';

export const coordinationDisplayTranslators: readonly DisplayTranslator[] = [
  {
    id: 'builtin:coordination-run',
    pluginId: 'builtin',
    priority: 0,
    domains: ['coordination.run'],
    translate(input) {
      if (!coordinationRunClaimed(input.payload, input.surface)) return null;
      const run = input.payload as Partial<CoordRunDto> & { readonly id: string };
      const view = coordinationRunView(run);
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: view.title,
        ...(view.subtitle !== undefined ? { subtitle: view.subtitle } : {}),
        badge: view.badge,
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
      if (!coordinationStateClaimed(input.payload, input.surface)) return null;
      const entry = input.payload as Partial<CoordStateEntryDto> & { readonly key: string };
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: entry.key,
        badge: { label: `v${entry.version ?? 1}`, tone: 'neutral' },
        body: {
          type: 'text',
          text: summarizeCoordinationState(entry.value),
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
      if (!coordinationChannelClaimed(input.payload, input.surface)) return null;
      const channel = input.payload as Partial<CoordChannelSummaryDto> & { readonly address: string };
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        title: coordinationChannelTitle(channel),
        badge: { label: coordinationChannelBadgeLabel(channel), tone: 'info' },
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
      if (!coordinationWorkspaceClaimed(input.payload, input.surface)) return null;
      const ws = input.payload as Partial<CoordWorkspaceDto> & { readonly branch: string };
      return {
        id: input.id,
        sourcePluginId: 'builtin',
        body: {
          type: 'facts',
          items: [
            { label: 'Branch', value: ws.branch },
            { label: 'Path', value: ws.worktreePath ?? '—' },
            { label: 'Base', value: coordinationWorkspaceBase(ws) },
          ],
        },
      };
    },
  },
];
