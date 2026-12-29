/**
 * Maps the runtime `AgentGate` onto the shared `ServerHookPipeline`.
 *
 * `agent.beforeLaunch` and `agent.beforePrompt` run for every harness launch and prompt,
 * including coordinator spawns, wake prompts and steers, which never pass a web route.
 * A hook that vetoes denies the action. A hook that throws also denies, because a policy
 * that stops working must not silently let everything through; a plugin that wants the
 * opposite registers with `onError: 'skip'`. Only the user message can be rewritten.
 */

import type {
  AgentGate,
  AgentGateLaunchCheck,
  AgentGatePromptCheck,
  AgentGateVerdict,
} from '@dirijen/runtime';
import { runBefore, type ServerHookPipeline } from '@dirijen/web-sdk/server';

const FAILED_REASON = 'a plugin policy hook failed';

class GateVeto extends Error {
  readonly vetoReason: string;

  constructor(reason: string) {
    super(reason);
    this.vetoReason = reason;
  }
}

async function guarded(run: () => Promise<AgentGateVerdict>): Promise<AgentGateVerdict> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof GateVeto) return { allow: false, reason: error.vetoReason };
    return { allow: false, reason: FAILED_REASON };
  }
}

const options = { cancelError: (reason: string) => new GateVeto(reason) };

export function createAgentGate(hooks: ServerHookPipeline): AgentGate {
  const launch: AgentGateLaunchCheck = (input) =>
    guarded(async () => {
      await runBefore(hooks, 'agent.beforeLaunch', { ...input }, options);
      return undefined;
    });
  const prompt: AgentGatePromptCheck = (input) =>
    guarded(async () => {
      const hooked = await runBefore(hooks, 'agent.beforePrompt', { ...input }, options);
      return hooked.text !== input.text ? { text: hooked.text } : undefined;
    });
  // Getters, not plain methods: with no plugin hook registered the runtime sees no gate at all, so a
  // host without policy plugins takes exactly the code path it took before the gate existed.
  return {
    get beforeLaunch() {
      return hooks.has?.('agent.beforeLaunch') === true ? launch : undefined;
    },
    get beforePrompt() {
      return hooks.has?.('agent.beforePrompt') === true ? prompt : undefined;
    },
  };
}
