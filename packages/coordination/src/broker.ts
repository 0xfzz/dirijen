/**
 * P4 — Broker & Transport.
 *
 * Facade over the broker's protocol types, parameter parsing, declarative
 * method registry/dispatcher, server, and Effect-backed client.
 */

export {
  type CoordClient,
  type CoordClientOptions,
  coordCallEffect,
  createCoordClient,
} from './broker/client.ts';
export {
  COORD_METHODS,
  createMethodRegistry,
  DEFAULT_METHOD_REGISTRY,
  dispatchCoordRequest,
  MethodRegistry,
  type MethodRegistryOptions,
} from './broker/dispatch.ts';
export {
  type CoordServer,
  type CoordServerOptions,
  createCoordServer,
  DEFAULT_MAX_CONCURRENT_PER_SOCKET,
  DEFAULT_MAX_PENDING_PER_SOCKET,
} from './broker/server.ts';
export {
  type CoordMethodContext,
  type CoordMethodDef,
  type CoordRequestFrame,
  type CoordResponseFrame,
  MAX_FRAME_BYTES,
} from './broker/types.ts';
