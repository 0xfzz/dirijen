/**
 * Harness integration-kind metadata shared by the Tools settings panel.
 *
 * The server's `/api/adapters/integrations` response carries descriptors with a
 * `kind` string; labels, grouping, and display order live here in one table.
 * Unknown/future kinds have a deterministic fallback instead of being dropped.
 */
import type { AdapterIntegrationsResponse } from '@dirijen/web-sdk';

export type HarnessToolStatus = AdapterIntegrationsResponse['adapters'][number]['statuses'][number];

export interface HarnessToolKindDescriptor {
  readonly id: string;
  readonly label: string;
  readonly groupLabel: string;
  readonly order: number;
}

export const HARNESS_TOOL_KINDS: readonly HarnessToolKindDescriptor[] = [
  { id: 'mcp', label: 'MCP', groupLabel: 'MCP', order: 10 },
  { id: 'skill', label: 'Skill', groupLabel: 'Skills', order: 20 },
];

const KIND_BY_ID = new Map(HARNESS_TOOL_KINDS.map((kind) => [kind.id, kind] as const));

function fallbackLabel(kind: string): string {
  const trimmed = kind.trim();
  return trimmed === '' ? 'Other' : trimmed.toUpperCase();
}

export function harnessToolKindDescriptor(kind: string): HarnessToolKindDescriptor {
  const known = KIND_BY_ID.get(kind);
  if (known !== undefined) return known;
  const label = fallbackLabel(kind);
  return { id: kind, label, groupLabel: label, order: Number.MAX_SAFE_INTEGER };
}

export function harnessToolKindLabel(kind: string): string {
  return harnessToolKindDescriptor(kind).label;
}

export function harnessToolKindGroupLabel(kind: string): string {
  return harnessToolKindDescriptor(kind).groupLabel;
}

/** Known kinds in descriptor order, followed by unknown kinds sorted by id. */
export function orderHarnessToolKinds(kinds: Iterable<string>): string[] {
  const present = new Set(kinds);
  const known = HARNESS_TOOL_KINDS.filter((kind) => present.has(kind.id)).map((kind) => kind.id);
  const unknown = [...present].filter((kind) => !KIND_BY_ID.has(kind)).sort((a, b) => a.localeCompare(b));
  return [...known, ...unknown];
}

/** Single "does this harness need action for this status?" predicate. */
export function integrationStatusNeedsWork(status: HarnessToolStatus | undefined): boolean {
  if (status === undefined || !status.supported) return false;
  return !status.installed || status.upToDate === false || status.detail !== undefined;
}
