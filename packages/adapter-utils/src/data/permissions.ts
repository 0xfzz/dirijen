import { PERMISSION_MODE_IDS, type PermissionMode } from '@dirijen/protocol/adapter';

/**
 * Derive the permission modes an adapter offers from its spec mapping.
 *
 * Canonical ids come first in protocol order, followed by any extra harness ids
 * sorted alphabetically. Human-readable labels belong in clients, not wrappers
 * or core.
 */
export function permissionModesFrom(modes: Record<string, string> | undefined): PermissionMode[] {
  if (!modes) return [];
  const declared = new Set(Object.keys(modes));
  const canonical = PERMISSION_MODE_IDS.filter((id) => declared.has(id)).map((id) => ({ id }));
  const known = new Set<string>(PERMISSION_MODE_IDS);
  const extra = [...declared]
    .filter((id) => !known.has(id))
    .sort()
    .map((id) => ({ id }));
  return [...canonical, ...extra];
}
