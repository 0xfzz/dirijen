import type { AdapterInfo } from '../../../shared/api.ts';

/**
 * Capability gating, as data.
 *
 * A harness declares what it can do in `AdapterInfo.capabilities` (core's
 * `Capabilities`). Two kinds of flag live there and core treats them
 * differently, so the UI must too — an "enabled" button in front of a call core
 * refuses is exactly the lie this file exists to prevent:
 *
 *   - **refuses-when-false** (`fork`, `modes`, `selectModel`): core only refuses
 *     when the flag is explicitly `false`, so an omitted flag still works.
 *   - **needs-true** (`compact`, `rollback`, `config`, `shell`, `tasks`,
 *     `commands`): core's `requireDeclared` refuses anything that is not `true`,
 *     because nothing else implies these. An omitted flag means "not promised".
 *
 * Each gated control renders DISABLED with this reason shown as text, never
 * hidden: a user learns what their harness cannot do.
 */
export type GatedFlag =
  | 'fork'
  | 'modes'
  | 'selectModel'
  | 'compact'
  | 'rollback'
  | 'config'
  | 'shell'
  | 'tasks'
  | 'commands';

interface Declaration {
  /** How core reads the flag. */
  gate: 'refuses-when-false' | 'needs-true';
  /** A verb phrase, so the reason reads as a sentence. */
  feature: string;
}

const DECLARATIONS: Record<GatedFlag, Declaration> = {
  fork: { gate: 'refuses-when-false', feature: 'branch this conversation into a new session' },
  modes: { gate: 'refuses-when-false', feature: 'switch its autonomy mode' },
  selectModel: { gate: 'refuses-when-false', feature: 'be told which model to use' },
  compact: { gate: 'needs-true', feature: 'summarise its own context' },
  rollback: { gate: 'needs-true', feature: 'drop turns from the conversation' },
  config: { gate: 'needs-true', feature: 'change its configuration options' },
  shell: { gate: 'needs-true', feature: 'run a shell command in the session' },
  tasks: { gate: 'needs-true', feature: 'stop a background task' },
  commands: { gate: 'needs-true', feature: 'advertise a command catalogue' },
};

export interface Availability {
  available: boolean;
  /** Why it is unavailable, as text a human can read. `null` when available. */
  reason: string | null;
}

const WAITING: Availability = {
  available: false,
  reason: 'Reading what this harness declares…',
};

/**
 * Can this control be offered, and if not, what should the user read?
 *
 * `adapter === undefined` is a loading state, not a refusal, so the reason says
 * so rather than blaming the harness.
 */
export function availability(adapter: AdapterInfo | undefined, flag: GatedFlag): Availability {
  if (adapter === undefined) return WAITING;

  const declaration = DECLARATIONS[flag];
  const declared = adapter.capabilities[flag];

  if (declaration.gate === 'refuses-when-false') {
    if (declared === false) {
      return {
        available: false,
        reason: `${adapter.name} declares capabilities.${flag} = false, so it cannot ${declaration.feature}.`,
      };
    }
    return { available: true, reason: null };
  }

  if (declared === true) return { available: true, reason: null };
  return {
    available: false,
    reason: `${adapter.name} does not declare capabilities.${flag}, so Dirijen will not ask it to ${declaration.feature}.`,
  };
}

/**
 * Native import is gated by the adapter's SHAPE, not by a capability flag:
 * `session.importable` is derived from `listNativeSessions` being implemented.
 */
export function importAvailability(adapter: AdapterInfo | undefined): Availability {
  if (adapter === undefined) return WAITING;
  if (adapter.session.importable) return { available: true, reason: null };
  return {
    available: false,
    reason: `${adapter.name} does not list its existing sessions (session.importable is false), so there is nothing to adopt.`,
  };
}

/**
 * Steer is gated on the adapter's session SHAPE, not on a capability flag:
 * core derives `session.longLived` from the adapter implementing `openSession`.
 * A process-per-turn harness has no running turn to inject text into.
 *
 * PLAN §11 open question 2 is the honest limit of this: `longLived` cannot tell
 * "can steer" from "can queue and switch live", so a long-lived harness may
 * still refuse — and when it does, core's own refusal explains it.
 */
export function steerAvailability(adapter: AdapterInfo | undefined): Availability {
  if (adapter === undefined) return WAITING;
  if (adapter.session.longLived) return { available: true, reason: null };
  return {
    available: false,
    reason: `${adapter.name} runs one process per turn (session.longLived is false), so there is no running turn to steer into — Queue instead.`,
  };
}

/**
 * Operations core only allows on an idle session (`compact`, `shell`, `config`
 * changes, a rollback) — core's own guard is "no live turn", and these two
 * states are unambiguously one.
 */
export function idleAvailability(state: string): Availability {
  if (state === 'working' || state === 'starting') {
    return { available: false, reason: 'A turn is running. Interrupt it, or wait for it to finish.' };
  }
  return { available: true, reason: null };
}

/** The first reason that applies, so a control shows its most specific blocker. */
export function firstReason(...candidates: Availability[]): string | null {
  for (const candidate of candidates) {
    if (!candidate.available) return candidate.reason;
  }
  return null;
}
