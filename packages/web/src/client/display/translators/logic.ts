/**
 * Pure claim/label logic for the built-in display translators.
 *
 * Extracted from `display/translators/{files,attention,coordination}.tsx` so
 * payload gating, fallback registry choice, titles/badges, and state-value
 * summarization can be modeled without React/JSX or the transcript renderer.
 */

import { channelSlug } from '@dirijen/web-sdk';
import type {
  CoordChannelSummaryDto,
  CoordRunDto,
  CoordStateEntryDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import type { FilePreviewAdapterContext, FilePreviewRegistry } from '../../files/previewers/types.tsx';

export interface FilePreviewDisplayPayload {
  readonly ctx: FilePreviewAdapterContext;
  readonly registry?: FilePreviewRegistry;
}

/** Validate a `file.preview` payload and resolve its adapter (caller registry wins). */
export function resolveFilePreviewTranslation(
  payload: unknown,
  fallbackRegistry: FilePreviewRegistry,
): {
  readonly ctx: FilePreviewAdapterContext;
  readonly adapter: ReturnType<FilePreviewRegistry['resolve']>;
} | null {
  if (payload === null || payload === undefined || typeof payload !== 'object') return null;
  const ctx = (payload as Partial<FilePreviewDisplayPayload>).ctx;
  if (ctx === undefined) return null;
  const registry = (payload as Partial<FilePreviewDisplayPayload>).registry ?? fallbackRegistry;
  return { ctx, adapter: registry.resolve(ctx.file) };
}

/** Attention translator claims only object payloads carrying request + answer. */
export function attentionPayloadClaimed(payload: unknown): boolean {
  if (payload === null || payload === undefined || typeof payload !== 'object') return false;
  const typed = payload as { request?: unknown; answer?: unknown };
  return typed.request !== undefined && typed.answer !== undefined;
}

export function coordinationRunClaimed(payload: unknown, surface: string): boolean {
  if (surface === 'inspector') return false;
  const run = payload as Partial<CoordRunDto> | null | undefined;
  return run !== null && run !== undefined && typeof run.id === 'string';
}

export interface CoordinationRunView {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge: { readonly label: string; readonly tone: 'info' | 'success' | 'danger' };
}

export function summarizeCoordinationState(value: unknown): string {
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

export function coordinationRunView(run: Partial<CoordRunDto>): CoordinationRunView {
  const title = run.title?.trim() || (run.kind ? `${run.kind} run` : 'Coordination run');
  return {
    title,
    ...(run.kind !== undefined ? { subtitle: `${run.kind} run` } : {}),
    badge: {
      label: run.state ?? 'active',
      tone: RUN_STATE_TONE[run.state ?? 'active'] ?? 'danger',
    },
  };
}

export function coordinationStateClaimed(payload: unknown, surface: string): boolean {
  if (surface === 'inspector') return false;
  const entry = payload as Partial<CoordStateEntryDto> | null | undefined;
  return entry !== null && entry !== undefined && typeof entry.key === 'string';
}

export function coordinationChannelClaimed(payload: unknown, surface: string): boolean {
  if (surface === 'inspector') return false;
  const channel = payload as Partial<CoordChannelSummaryDto> | null | undefined;
  return channel !== null && channel !== undefined && typeof channel.address === 'string';
}

export function coordinationChannelTitle(channel: Partial<CoordChannelSummaryDto>): string {
  return `#${channel.slug ?? channelSlug(channel.address ?? '')}`;
}

export function coordinationChannelBadgeLabel(channel: Partial<CoordChannelSummaryDto>): string {
  return `${channel.messageCount ?? 0} msgs`;
}

export function coordinationWorkspaceClaimed(payload: unknown, surface: string): boolean {
  if (surface === 'inspector') return false;
  const ws = payload as Partial<CoordWorkspaceDto> | null | undefined;
  return ws !== null && ws !== undefined && typeof ws.branch === 'string';
}

export function coordinationWorkspaceBase(ws: Partial<CoordWorkspaceDto>): string {
  return ws.baseRef ?? ws.baseCommit?.slice(0, 8) ?? '—';
}
