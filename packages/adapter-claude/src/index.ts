/**
 * `@dirijen/adapter-claude` — wraps Claude Code for the Dirijen Protocol.
 */
import type { AgentAdapter, CoreCtx } from '@dirijen/core/adapter';
import { defineExecAdapter } from '@dirijen/exec';
import { claudeSpec } from './claude.ts';

export { claudeControl, claudePromptFrame, claudeReply } from './claude-control.ts';
export { claudeSpec };

/** Build the Claude Code `AgentAdapter`. */
export const createClaudeAdapter = (deps?: { ctx: CoreCtx }): AgentAdapter =>
  defineExecAdapter(claudeSpec, deps);

export default claudeSpec;
