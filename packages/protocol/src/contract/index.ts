/**
 * Internal contract barrel (no package subpath export — import `@dirijen/protocol`).
 *
 * Types plus pure type guards only. No logic, no dependencies (ch. 7 §8.12).
 *
 * If you are *consuming* dirijen (a UI, a script, an orchestrator), import the
 * package entrypoint instead — that is interface B.
 */

export * from './adapter.ts';
export * from './api.ts';
export * from './attention.ts';
export * from './commands.ts';
export * from './ctx.ts';
export * from './events.ts';
export * from './fs.ts';
export * from './integrations.ts';
export * from './mcp.ts';
export * from './message.ts';
export * from './primitives.ts';
export * from './recall.ts';
export * from './state.ts';
export * from './tool.ts';
export * from './version.ts';
