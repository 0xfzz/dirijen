/**
 * Declarative agent-catalog tier registry.
 *
 * Built-in tiers (`db < user < workspace`) are plain specs seeded into the
 * default registry. Plugins/extensions can register additional file tiers as
 * data only: `id`, precedence, trust metadata, and path rules.
 */
import { WORKSPACE_DIR_NAME } from '@dirijen/platform/config';
import { type CatalogTierId, CoordError } from '../types.ts';

export type CatalogTierStorage =
  | { readonly kind: 'database' }
  | {
      readonly kind: 'file';
      readonly root: 'stateDir' | 'cwd';
      readonly segments: readonly string[];
    };

export interface CatalogTierSpec {
  readonly id: CatalogTierId;
  /** Ascending overlay order; higher precedence overrides lower tiers. */
  readonly precedence: number;
  /**
   * Trusted tiers contribute the baseline cost-tier anti-downgrade floor and
   * keep their `permissionMode` for non-coordinator callers. Untrusted tiers
   * (like built-in `workspace`) are floored against trusted entries and lose
   * `permissionMode` for non-coordinator callers.
   */
  readonly trusted: boolean;
  readonly storage: CatalogTierStorage;
  readonly description?: string;
}

export interface CatalogTierRegistryOptions {
  /** Seed the built-in `db`, `user`, and `workspace` tiers (default true). */
  readonly includeBuiltins?: boolean;
  /** Additional tier specs to register in order. */
  readonly tiers?: readonly CatalogTierSpec[];
}

const TIER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function assertValidTierSpec(spec: CatalogTierSpec): void {
  if (typeof spec.id !== 'string' || !TIER_ID_RE.test(spec.id)) {
    throw new CoordError('INVALID_STATE', `invalid catalog tier id '${String(spec.id)}'`);
  }
  if (typeof spec.precedence !== 'number' || !Number.isFinite(spec.precedence)) {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' precedence must be a finite number`);
  }
  if (typeof spec.trusted !== 'boolean') {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' trusted must be a boolean`);
  }
  const storage = spec.storage;
  if (typeof storage !== 'object' || storage === null) {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' requires a storage spec`);
  }
  if (storage.kind === 'database') return;
  if (storage.kind !== 'file') {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' has an unsupported storage kind`);
  }
  if (storage.root !== 'stateDir' && storage.root !== 'cwd') {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' path root must be 'stateDir' or 'cwd'`);
  }
  if (!Array.isArray(storage.segments) || storage.segments.length === 0) {
    throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' requires at least one path segment`);
  }
  for (const segment of storage.segments) {
    if (typeof segment !== 'string' || segment === '.' || segment === '..' || !SEGMENT_RE.test(segment)) {
      throw new CoordError(
        'INVALID_STATE',
        `catalog tier '${spec.id}' has an invalid path segment '${String(segment)}'`,
      );
    }
  }
}

function cloneTierSpec(spec: CatalogTierSpec): CatalogTierSpec {
  return spec.storage.kind === 'file'
    ? { ...spec, storage: { ...spec.storage, segments: [...spec.storage.segments] } }
    : { ...spec, storage: { ...spec.storage } };
}

export const BUILTIN_CATALOG_TIERS: readonly CatalogTierSpec[] = [
  {
    id: 'db',
    precedence: 0,
    trusted: true,
    storage: { kind: 'database' },
    description: 'coord_catalog table in dirijen.db',
  },
  {
    id: 'user',
    precedence: 1,
    trusted: true,
    storage: { kind: 'file', root: 'stateDir', segments: ['agent-catalog.json'] },
    description: '<stateDir>/agent-catalog.json',
  },
  {
    id: 'workspace',
    precedence: 2,
    trusted: false,
    storage: {
      kind: 'file',
      root: 'cwd',
      segments: [WORKSPACE_DIR_NAME, 'agent-catalog.json'],
    },
    description: `<cwd>/${WORKSPACE_DIR_NAME}/agent-catalog.json`,
  },
];

export class CatalogTierRegistry {
  private readonly tiers = new Map<string, CatalogTierSpec>();

  constructor(options: CatalogTierRegistryOptions = {}) {
    if (options.includeBuiltins !== false) {
      for (const spec of BUILTIN_CATALOG_TIERS) this.register(spec);
    }
    if (options.tiers !== undefined) {
      for (const spec of options.tiers) this.register(spec);
    }
  }

  register(spec: CatalogTierSpec): this {
    assertValidTierSpec(spec);
    if (this.tiers.has(spec.id)) {
      throw new CoordError('INVALID_STATE', `catalog tier '${spec.id}' is already registered`);
    }
    if (spec.storage.kind === 'database') {
      for (const existing of this.tiers.values()) {
        if (existing.storage.kind === 'database') {
          throw new CoordError(
            'INVALID_STATE',
            `catalog tier '${spec.id}' conflicts with database tier '${existing.id}'`,
          );
        }
      }
    }
    this.tiers.set(spec.id, cloneTierSpec(spec));
    return this;
  }

  registerTier(spec: CatalogTierSpec): this {
    return this.register(spec);
  }

  has(id: string): boolean {
    return this.tiers.has(id);
  }

  get(id: string): CatalogTierSpec | undefined {
    return this.tiers.get(id);
  }

  /** Tiers in ascending precedence (registration order breaks ties). */
  list(): readonly CatalogTierSpec[] {
    return [...this.tiers.values()].sort((a, b) => a.precedence - b.precedence);
  }

  ids(): readonly string[] {
    return this.list().map((spec) => spec.id);
  }

  isTrusted(id: string): boolean {
    return this.tiers.get(id)?.trusted === true;
  }
}

export function createCatalogTierRegistry(options?: CatalogTierRegistryOptions): CatalogTierRegistry {
  return new CatalogTierRegistry(options);
}

export const DEFAULT_CATALOG_TIER_REGISTRY = new CatalogTierRegistry();
