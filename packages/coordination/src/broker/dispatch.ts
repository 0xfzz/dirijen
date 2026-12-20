/**
 * Declarative broker method registry and request dispatch.
 */
import { errorMessage } from '@dirijen/protocol';
import type { CoordService } from '../service.ts';
import { CoordError } from '../types.ts';
import { COORD_CORE_METHODS } from './dispatch-core-methods.ts';
import { COORD_PARTICIPANT_METHODS } from './dispatch-participant-methods.ts';
import type { CoordMethodDef, CoordRequestFrame, CoordResponseFrame } from './types.ts';

export const COORD_METHODS: Readonly<Record<string, CoordMethodDef>> = {
  ...COORD_CORE_METHODS,
  ...COORD_PARTICIPANT_METHODS,
};

export async function dispatchCoordRequest(
  service: CoordService,
  frame: CoordRequestFrame,
  now: () => number,
  signal?: AbortSignal,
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
  if (!Object.hasOwn(COORD_METHODS, frame.method)) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'INVALID_STATE',
      message: `unknown method '${frame.method}'`,
    };
  }
  const def = COORD_METHODS[frame.method];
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
    if (error instanceof CoordError) {
      return { id: frame.id, kind: 'err', code: error.code, message: error.message };
    }
    const message = errorMessage(error);
    return { id: frame.id, kind: 'err', code: 'INVALID_STATE', message };
  }
}
