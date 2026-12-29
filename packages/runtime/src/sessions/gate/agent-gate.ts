/**
 * Agent gate: one allow/deny (and user-message rewrite) checkpoint that every
 * harness launch and every prompt passes, whoever started it.
 *
 * The runtime stays unaware of plugins: a host supplies the gate, the same way
 * it supplies `launchOverrides`. A verdict can allow, deny, or rewrite the user
 * message. It has no field for a system prompt, environment or arguments, so a
 * gate can never reach beyond the message the user (or a coordinator) wrote.
 */

import { DirijenError } from '@dirijen/protocol';

/** Where a prompt entered the runtime. Queued drains are not re-gated: they passed as `prompt`. */
export type AgentGatePromptOrigin = 'prompt' | 'steer';

export interface AgentGateLaunchInput {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly cwd: string;
  readonly model?: string;
}

export interface AgentGatePromptInput extends AgentGateLaunchInput {
  readonly text: string;
  readonly origin: AgentGatePromptOrigin;
}

/** `undefined` or `{ allow: true }` lets the action through. */
export type AgentGateVerdict =
  | undefined
  | { readonly allow?: true; readonly text?: string }
  | { readonly allow: false; readonly reason?: string };

export type AgentGateLaunchCheck = (
  input: AgentGateLaunchInput,
) => Promise<AgentGateVerdict> | AgentGateVerdict;
export type AgentGatePromptCheck = (
  input: AgentGatePromptInput,
) => Promise<AgentGateVerdict> | AgentGateVerdict;

/** A check may be absent at any moment (a host can add or drop one), so it is read once per use. */
export interface AgentGate {
  readonly beforeLaunch?: AgentGateLaunchCheck | undefined;
  readonly beforePrompt?: AgentGatePromptCheck | undefined;
}

const DEFAULT_DENY_REASON = 'blocked by an agent gate';

function denial(action: string, reason: string | undefined): DirijenError {
  return new DirijenError(
    'POLICY_REQUIRED',
    `${action} denied: ${reason ?? DEFAULT_DENY_REASON}`,
    'A host policy refused this action. Change the request or ask the host owner.',
  );
}

function assertAllowed(action: string, verdict: AgentGateVerdict): void {
  if (verdict !== undefined && verdict.allow === false) throw denial(action, verdict.reason);
}

/** Whether a gate exists that wants to see prompts. Callers skip the `await` entirely when it does not. */
export function gatesPrompts(gate: AgentGate | undefined): boolean {
  return gate?.beforePrompt !== undefined;
}

/** Throws a `POLICY_REQUIRED` error when the gate denies opening a harness session. */
export async function gateLaunch(gate: AgentGate | undefined, input: AgentGateLaunchInput): Promise<void> {
  const before = gate?.beforeLaunch;
  if (before === undefined) return;
  assertAllowed('launch', await before.call(gate, input));
}

/**
 * Returns the text to send. A deny throws `POLICY_REQUIRED`; a rewrite replaces
 * the text only when it is a non-blank string.
 */
export async function gatePrompt(gate: AgentGate | undefined, input: AgentGatePromptInput): Promise<string> {
  const before = gate?.beforePrompt;
  if (before === undefined) return input.text;
  const verdict = await before.call(gate, input);
  assertAllowed(input.origin, verdict);
  const rewritten = verdict !== undefined && verdict.allow !== false ? verdict.text : undefined;
  return typeof rewritten === 'string' && rewritten.trim() !== '' ? rewritten : input.text;
}
