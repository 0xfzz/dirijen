/**
 * Declarative broker method registry and request dispatch.
 */
import { errorMessage } from '@dirijen/protocol';
import { RecipeGuidanceError } from '../recipes/guidance.ts';
import type { CoordService } from '../service.ts';
import { CoordError } from '../types.ts';
import { COORD_CORE_METHODS } from './dispatch-core-methods.ts';
import { COORD_DELEGATION_METHODS } from './dispatch-delegation-methods.ts';
import { COORD_PARTICIPANT_METHODS } from './dispatch-participant-methods.ts';
import type { CoordMethodDef, CoordRequestFrame, CoordResponseFrame } from './types.ts';

const METHOD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

function normalizeMethodNamespace(namespace: string): string {
  if (typeof namespace !== 'string') {
    throw new CoordError('INVALID_STATE', 'method namespace must be a non-empty string');
  }
  const trimmed = namespace.endsWith('.') ? namespace.slice(0, -1) : namespace;
  if (trimmed === '' || trimmed.endsWith('.') || !METHOD_NAME_RE.test(trimmed)) {
    throw new CoordError(
      'INVALID_STATE',
      `invalid method namespace '${namespace}' (use dot-separated alphanumeric segments)`,
    );
  }
  return trimmed;
}

export interface MethodRegistryOptions {
  /** Seed the built-in core and participant broker methods (default true). */
  readonly includeDefaults?: boolean;
  /** Additional full method names to register. */
  readonly methods?: Readonly<Record<string, CoordMethodDef>>;
}

/**
 * Injectable broker method registry.
 *
 * Plugins/extensions can register a full method name or a namespace of local
 * method suffixes without editing the built-in tables. Duplicate names are
 * rejected so extensions cannot silently shadow core methods.
 */
export class MethodRegistry {
  private readonly defs = new Map<string, CoordMethodDef>();

  constructor(options: MethodRegistryOptions = {}) {
    if (options.includeDefaults !== false) {
      this.registerMethods(COORD_CORE_METHODS);
      this.registerMethods(COORD_PARTICIPANT_METHODS);
      this.registerMethods(COORD_DELEGATION_METHODS);
    }
    if (options.methods !== undefined) this.registerMethods(options.methods);
  }

  registerMethod(name: string, def: CoordMethodDef): this {
    if (typeof name !== 'string' || name.trim() === '' || !METHOD_NAME_RE.test(name)) {
      throw new CoordError('INVALID_STATE', `invalid broker method name '${String(name)}'`);
    }
    if (this.defs.has(name)) {
      throw new CoordError('INVALID_STATE', `broker method '${name}' is already registered`);
    }
    this.defs.set(name, def);
    return this;
  }

  registerMethods(methods: Readonly<Record<string, CoordMethodDef>>): this {
    for (const [name, def] of Object.entries(methods)) {
      this.registerMethod(name, def);
    }
    return this;
  }

  registerNamespace(namespace: string, methods: Readonly<Record<string, CoordMethodDef>> = {}): this {
    const ns = normalizeMethodNamespace(namespace);
    for (const [key, def] of Object.entries(methods)) {
      const fullName = key.startsWith(`${ns}.`) ? key : `${ns}.${key}`;
      this.registerMethod(fullName, def);
    }
    return this;
  }

  has(name: string): boolean {
    return this.defs.has(name);
  }

  get(name: string): CoordMethodDef | undefined {
    return this.defs.get(name);
  }

  names(): readonly string[] {
    return [...this.defs.keys()];
  }

  entries(): readonly (readonly [string, CoordMethodDef])[] {
    return [...this.defs.entries()];
  }

  toRecord(): Readonly<Record<string, CoordMethodDef>> {
    return Object.freeze(Object.fromEntries(this.defs));
  }
}

export function createMethodRegistry(options?: MethodRegistryOptions): MethodRegistry {
  return new MethodRegistry(options);
}

/** Default registry used by the legacy `COORD_METHODS` snapshot. */
export const DEFAULT_METHOD_REGISTRY = new MethodRegistry();

/** Built-in method table snapshot kept for backward compatibility. */
export const COORD_METHODS: Readonly<Record<string, CoordMethodDef>> = DEFAULT_METHOD_REGISTRY.toRecord();

function coordErrorFrame(id: string, error: CoordError): CoordResponseFrame {
  const frame: CoordResponseFrame = {
    id,
    kind: 'err',
    code: error.code,
    message: error.message,
    ...(error.nextStep !== undefined ? { nextStep: error.nextStep } : {}),
  };
  if (!(error instanceof RecipeGuidanceError)) return frame;
  return {
    ...frame,
    ...(error.requiredTool !== undefined ? { requiredTool: error.requiredTool } : {}),
    ...(error.skillUri !== undefined ? { skillUri: error.skillUri } : {}),
  };
}

export async function dispatchCoordRequest(
  service: CoordService,
  frame: CoordRequestFrame,
  now: () => number,
  signal?: AbortSignal,
  methods?: MethodRegistry,
): Promise<CoordResponseFrame> {
  const claims = await service.authority.verify(frame.auth);
  if (claims === null) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'UNAUTHORISED',
      message: 'invalid, expired, or revoked lease token',
    };
  }
  const registry = methods ?? service.methods ?? DEFAULT_METHOD_REGISTRY;
  const def = registry.get(frame.method);
  if (def === undefined) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'INVALID_STATE',
      message: `unknown method '${frame.method}'`,
    };
  }
  try {
    if (def.scope !== null) service.authority.authorize(claims, { scope: def.scope });
    const result = await def.handle(frame.params, claims, {
      service,
      now,
      ...(signal !== undefined ? { signal } : {}),
    });
    return { id: frame.id, kind: 'ok', result };
  } catch (error) {
    if (error instanceof CoordError) return coordErrorFrame(frame.id, error);
    const message = errorMessage(error);
    return { id: frame.id, kind: 'err', code: 'INVALID_STATE', message };
  }
}
