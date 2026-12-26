/**
 * Shared broker wire frames, method contracts, and endpoint parsing.
 */
import type { CoordService } from '../service.ts';
import {
  CoordError,
  type CoordErrorCode,
  type CoordEvent,
  type CoordMessage,
  type CoordScope,
  type LeaseClaims,
} from '../types.ts';

export const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB

export type CoordRequestFrame = {
  readonly id: string;
  readonly auth: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
};

export type CoordResponseFrame =
  | { readonly id: string; readonly kind: 'event'; readonly data: CoordEvent | CoordMessage }
  | { readonly id: string; readonly kind: 'ok'; readonly result: unknown }
  | {
      readonly id: string;
      readonly kind: 'err';
      readonly code: CoordErrorCode;
      readonly message: string;
      readonly nextStep?: string;
      readonly requiredTool?: string;
      readonly skillUri?: string;
    };

export interface CoordMethodContext {
  readonly service: CoordService;
  readonly now: () => number;
  readonly signal?: AbortSignal;
}

export interface CoordMethodDef {
  readonly scope: CoordScope | null;
  handle(params: Record<string, unknown>, claims: LeaseClaims, ctx: CoordMethodContext): Promise<unknown>;
}

export function parseTcpEndpoint(endpoint: string): { host: string; port: number } {
  const cleaned = endpoint.startsWith('tcp://') ? endpoint.slice('tcp://'.length) : endpoint;
  const separator = cleaned.lastIndexOf(':');
  if (separator <= 0) throw new CoordError('INVALID_STATE', `invalid TCP endpoint '${endpoint}'`);
  const host = cleaned.slice(0, separator);
  const port = Number(cleaned.slice(separator + 1));
  if (!Number.isFinite(port) || port <= 0) {
    throw new CoordError('INVALID_STATE', `invalid TCP port in '${endpoint}'`);
  }
  return { host, port };
}
