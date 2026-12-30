/**
 * `@dirijen/acp` — an ACP toolkit for wrapper authors.
 *
 * NOT part of the Dirijen Protocol. ACP (the Agent Client Protocol, JSON-RPC 2.0
 * over stdio) is one way a harness can be driven; a wrapper whose harness speaks
 * it can build its adapter here instead of writing the transport itself:
 *
 * ```ts
 * import { defineAcpAdapter, type AcpAdapterSpec } from '@dirijen/acp';
 * export const mySpec: AcpAdapterSpec = { id: 'mytool', argv: ['mytool', 'acp'], … };
 * export default defineAcpAdapter(mySpec);
 * ```
 *
 * Built on `@dirijen/protocol/adapter`, `@dirijen/harness-kit` (shared stdio
 * JSON-RPC transport), and `@dirijen/platform` (default AdapterCtx binding).
 */
export { acpCapabilities, defineAcpAdapter } from './define.ts';
export { modelsFromHandshakeSpec } from './models.ts';
export { type AcpSessionUpdateNotification, agentEventToAcpUpdate } from './server-updates.ts';
export type {
  AcpAdapterSpec,
  AcpAttentionSpec,
  AcpHoldTimeouts,
  AcpModelsSpec,
  AcpTimeoutsSpec,
  CompactSpec,
  CompactTurnResult,
  ElicitationSpec,
  ForkSpec,
  ModeLaunchSpec,
  ModelSessionSpec,
  ModelSetSpec,
  ModesSpec,
  SubagentChannelSpec,
  SubagentFrame,
  TaskLivenessSpec,
} from './spec.ts';
export * from './transport.ts';
