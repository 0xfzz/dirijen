/**
 * The canonical permission-mode vocabulary (ch. 9 §9.6).
 *
 * Four ids, defined once. They are what `CreateSession.permissionMode` accepts and
 * what a UI offers. A harness maps them onto its own values in
 * `spec.permissions.modes` — `{ bypass: 'bypassPermissions' }` — so the mapping
 * stays vendor vocabulary, and only the *ids* cross the boundary.
 *
 * The names live here, not in an adapter and not in a UI, because "no vendor
 * vocabulary in core" is only half the rule: the shared vocabulary still has to
 * live somewhere both sides can read, or every consumer invents its own. That is
 * exactly what the sample web client had to do before this existed.
 */
import type { PermissionMode } from '../contract/adapter.ts';

export const CANONICAL_PERMISSION_MODES: readonly PermissionMode[] = [
  { id: 'ask', name: 'Ask', detail: 'Ask before each action that needs approval.' },
  {
    id: 'accept-edits',
    name: 'Accept edits',
    detail: 'Apply file edits without asking; ask for everything else.',
  },
  { id: 'plan', name: 'Plan', detail: 'Read-only: propose a plan and change nothing.' },
  {
    id: 'bypass',
    name: 'Bypass',
    detail: 'Approve everything without asking. Use only on a sandbox you trust.',
  },
];

/** The canonical ids, in catalog order. */
export const PERMISSION_MODE_IDS: readonly string[] = CANONICAL_PERMISSION_MODES.map((mode) => mode.id);

/**
 * The modes an adapter actually offers, derived from the ones its spec maps.
 *
 * Canonical modes come first, in catalog order, so every adapter lists them the
 * same way. An id a harness declares that is *not* in the catalog is kept rather
 * than dropped — a harness may have a mode we never anticipated — and is named by
 * its id, which is honest about the fact that we have nothing better to call it.
 *
 * Pure, so it is directly testable and cannot drift from the spec it reads.
 */
export function permissionModesFrom(modes: Record<string, string> | undefined): PermissionMode[] {
  if (!modes) return [];
  const declared = Object.keys(modes);
  const canonical = CANONICAL_PERMISSION_MODES.filter((mode) => declared.includes(mode.id));
  const known = new Set(canonical.map((mode) => mode.id));
  const extra = declared
    .filter((id) => !known.has(id))
    .sort()
    .map((id) => ({ id, name: id }));
  return [...canonical, ...extra];
}
