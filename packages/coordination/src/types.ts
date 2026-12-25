/**
 * Coordination primitive contracts (bricks P1–P9).
 *
 * This module is the public vocabulary above `@dirijen/protocol`: branded ids,
 * message/event envelopes, lease claims, resource caps, catalog profiles, and
 * port interfaces. It carries no transport, storage, or recipe logic.
 *
 * It is a facade over cohesion-focused slices under `./types/`: primitives,
 * messages, authority, catalog, runs/state, workspaces, participants, and hooks.
 * Every symbol is re-exported so existing imports keep working unchanged.
 */
export * from './types/authority.ts';
export * from './types/catalog.ts';
export * from './types/hooks.ts';
export * from './types/messages.ts';
export * from './types/participants.ts';
export * from './types/primitives.ts';
export * from './types/runs-state.ts';
export * from './types/workspaces.ts';
