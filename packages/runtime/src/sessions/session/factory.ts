/**
 * Building a `Session` record from a `CreateSession` request.
 *
 * Factory: construction (ids, defaults, the attention policy) lives here, apart
 * from the manager that owns lifecycle and I/O, so the shape of a new session can
 * be tested without a runtime.
 */

import type { AgentAdapter, CreateSession, Session } from '@dirijen/protocol';
import { PolicyRequiredError } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';
import type { PolicyEngine } from '../../policy.ts';
import type { Store } from '../../store.ts';

export type NoAnswerPolicy = Session['onNoAnswer'];

export interface SessionFactory {
  /** Resolve what happens when nobody answers; refuses a deadlocking policy. */
  resolveNoAnswer(adapter: AgentAdapter, init: CreateSession): NoAnswerPolicy;
  /** A fresh `starting` session. Not yet stored or published. */
  build(adapter: AgentAdapter, init: CreateSession, onNoAnswer: NoAnswerPolicy): Session;
}

export interface FactoryDeps {
  store: Store;
  bus?: Pick<Bus, 'items'>;
  policy: PolicyEngine;
  defaultOnNoAnswer: NoAnswerPolicy;
  now: () => number;
}

const SES_ID_RE = /^ses_(\d+)$/;

function parseNumericSessionId(id: string): number | null {
  const match = SES_ID_RE.exec(id);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function createSessionFactory(deps: FactoryDeps): SessionFactory {
  const { store, bus, policy, now } = deps;
  let maxSeen = 0;

  const noteId = (id: string | null | undefined): void => {
    if (!id) return;
    const numeric = parseNumericSessionId(id);
    if (numeric !== null && numeric > maxSeen) maxSeen = numeric;
  };

  if (typeof store.allSessions === 'function') {
    for (const session of store.allSessions()) noteId(session.id);
  }
  if (bus) {
    for (const item of bus.items()) noteId(item.sessionId);
  }

  let counter = maxSeen;

  const hasBusHistory = (id: string): boolean => {
    if (!bus) return false;
    for (const item of bus.items()) {
      if (item.sessionId === id) return true;
    }
    return false;
  };

  // Never reuse an id that already exists in the store OR in the event log
  // (even after a session is closed/deleted and the process restarts): reusing
  // a deleted session's id would replay its old transcript into a new session.
  const nextId = (): string => {
    let id: string;
    do {
      counter += 1;
      id = `ses_${counter}`;
    } while (store.getSession(id) || hasBusHistory(id));
    return id;
  };

  return {
    resolveNoAnswer(adapter, init) {
      const onNoAnswer = init.onNoAnswer ?? adapter.onNoAnswer ?? deps.defaultOnNoAnswer;
      if (adapter.attention.structured) return onNoAnswer;
      // §9.3: a harness that cannot ask must be pre-authorised or deny — never
      // left waiting. Silence is not an answer, so a policy is required.
      if (policy.isEmpty() && init.onNoAnswer === undefined) throw new PolicyRequiredError(adapter.id);
      // `defer` with nobody to answer is a deadlock dressed as a policy.
      if (onNoAnswer === 'defer' && policy.isEmpty()) throw new PolicyRequiredError(adapter.id);
      return onNoAnswer;
    },

    build(adapter, init, onNoAnswer) {
      const mcpServers = init.mcpServers && init.mcpServers.length > 0 ? init.mcpServers : undefined;
      return {
        id: nextId(),
        adapterId: adapter.id,
        parentSessionId: init.parentSessionId ?? null,
        cwd: init.cwd,
        ...(init.title !== undefined ? { title: init.title } : {}),
        state: 'starting',
        nativeId: null,
        forkFrom: null,
        commands: [],
        availableModes: [],
        availableEfforts: [],
        ...(mcpServers ? { mcpServers } : {}),
        ...(init.model !== undefined ? { model: init.model } : {}),
        ...(init.permissionMode !== undefined ? { permissionMode: init.permissionMode } : {}),
        ...(init.effort !== undefined ? { effort: init.effort } : {}),
        createdAt: now(),
        updatedAt: now(),
        lastSeq: 0,
        pendingAttention: [],
        generation: 0,
        preAuthorized: !adapter.attention.structured,
        onNoAnswer,
        preAuthorize: init.onNoAnswer === 'allow_once' ? { allow: [], deny: [] } : null,
      };
    },
  };
}
