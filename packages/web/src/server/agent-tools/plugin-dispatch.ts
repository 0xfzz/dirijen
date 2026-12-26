/**
 * Host-side plugin agent-tool dispatcher (`plugin_guide` / `plugin_execute`).
 *
 * Enforces the full execution boundary around the pure SDK registry:
 * active plugin lifecycle + granted `agent:tools` capability + current
 * generation + schema-valid args + per-plugin bounded serial queue + timeout /
 * abort release-once + `agentTools.beforeExecute`/`afterExecute` hooks +
 * read-only scoped KV state + redacted audit logging/events.
 *
 * Implementation lives in cohesive helper modules next to this file; this
 * module preserves the public dispatcher entrypoint and type exports.
 */
import { createAsyncContextStore } from '@dirijen/platform';
import { createPluginExecutionEngine } from './plugin-dispatch-execution.ts';
import { createGuideHandler } from './plugin-dispatch-guide.ts';
import type {
  ExecutionContext,
  PluginAgentToolDispatcher,
  PluginAgentToolDispatcherDeps,
} from './plugin-dispatch-types.ts';

export type {
  PluginAgentToolDispatcher,
  PluginAgentToolDispatcherDeps,
  PluginAgentToolError,
  PluginExecuteFailure,
  PluginExecuteRequest,
  PluginExecuteResponse,
  PluginExecuteSuccess,
  PluginGuideDetail,
  PluginGuideRequest,
  PluginGuideResponse,
  PluginGuideSettingSummary,
  PluginGuideSummary,
  PluginGuideToolDescriptor,
  PluginGuideToolSummary,
} from './plugin-dispatch-types.ts';

export function createPluginAgentToolDispatcher(
  deps: PluginAgentToolDispatcherDeps,
): PluginAgentToolDispatcher {
  const executionStorage = createAsyncContextStore<ExecutionContext>();
  const guide = createGuideHandler(deps, () => executionStorage.getStore() !== undefined);
  const execution = createPluginExecutionEngine(deps, executionStorage);
  return {
    guide,
    execute: execution.execute,
    cancelPluginCalls: execution.cancelPluginCalls,
  };
}
