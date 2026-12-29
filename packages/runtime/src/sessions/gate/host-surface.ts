/**
 * The host-supplied hooks a runtime passes down unchanged: launch overrides, MCP specs, skill
 * preload, the agent gate and the close callback. Each layer forwards only the ones that are set,
 * which `exactOptionalPropertyTypes` forbids doing with a plain spread.
 */

import type { SessionsOptions } from '../session/config.ts';

export type HostSurface = Pick<
  SessionsOptions,
  'launchOverrides' | 'sessionMcpServers' | 'sessionSkillPreload' | 'agentGate' | 'onSessionClosed'
>;

/** The host-surface options of `opts` that are defined, and nothing else. */
export function hostSurfaceOptions(opts: HostSurface): HostSurface {
  return {
    ...(opts.launchOverrides !== undefined ? { launchOverrides: opts.launchOverrides } : {}),
    ...(opts.sessionMcpServers !== undefined ? { sessionMcpServers: opts.sessionMcpServers } : {}),
    ...(opts.sessionSkillPreload !== undefined ? { sessionSkillPreload: opts.sessionSkillPreload } : {}),
    ...(opts.agentGate !== undefined ? { agentGate: opts.agentGate } : {}),
    ...(opts.onSessionClosed !== undefined ? { onSessionClosed: opts.onSessionClosed } : {}),
  };
}
