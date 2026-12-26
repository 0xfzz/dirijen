/**
 * Agent-callable plugin tools: capability-facing contracts, a pure
 * generation-stamped registry, scoped KV state views, and a safe JSON-Schema
 * subset validator/dispatcher gate.
 *
 * This module is intentionally host-free and dependency-light so the kernel,
 * embedded hosts, and direct formal models can share one implementation. It
 * never uses `eval` or dynamic code generation, and every schema/value walk is
 * bounded in depth and node count.
 *
 * Implementation is split across cohesive helpers (`agent-tool-types.ts`,
 * `agent-tool-json.ts`, `agent-tool-schema.ts`, `agent-tool-state.ts`,
 * `agent-tool-registry.ts`); this file preserves the public import surface.
 */

export { createAgentToolRegistry } from './agent-tool-registry.ts';
export { validateAgentToolArgs, validateAgentToolSchema } from './agent-tool-schema.ts';
export { createAgentToolState } from './agent-tool-state.ts';
export type {
  AgentToolDescriptor,
  AgentToolGuide,
  AgentToolGuideMetadata,
  AgentToolHandler,
  AgentToolHandlerContext,
  AgentToolJsonSchema,
  AgentToolJsonType,
  AgentToolPluginSnapshot,
  AgentToolRegistry,
  AgentToolSchemaCheck,
  AgentToolState,
  AgentToolStateBackend,
  AgentToolStateOptions,
  AgentToolStateScope,
  AgentToolStateScopeName,
  AgentToolValidationResult,
  PluginAgentToolSpec,
  PluginAgentToolsAccess,
  RegisteredAgentGuide,
  RegisteredAgentTool,
} from './agent-tool-types.ts';
export {
  AGENT_TOOL_DEFAULT_TIMEOUT_MS,
  AGENT_TOOL_MAX_GUIDE_BYTES,
  AGENT_TOOL_MAX_QUEUED_PER_PLUGIN,
  AGENT_TOOL_MAX_RESULT_BYTES,
  AGENT_TOOL_MAX_SCHEMA_DEPTH,
  AGENT_TOOL_MAX_SCHEMA_NODES,
  AGENT_TOOL_MAX_TIMEOUT_MS,
  AGENT_TOOL_MAX_VALUE_DEPTH,
  AGENT_TOOL_MAX_VALUE_NODES,
  AGENT_TOOL_NAME_RE,
  AGENT_TOOL_STATE_SCOPES,
} from './agent-tool-types.ts';
