/**
 * Building a `Session` record from a `CreateSession` request.
 *
 * Factory: construction (ids, defaults, the attention policy) lives here, apart
 * from the manager that owns lifecycle and I/O, so the shape of a new session can
 * be tested without a runtime.
 */

import type { AgentAdapter } from '../../contract/adapter.ts';
import type { CreateSession, Session } from '../../contract/api.ts';
import { PolicyRequiredError } from '../errors.ts';
import type { PolicyEngine } from '../policy.ts';
import type { Store } from '../store.ts';

export type NoAnswerPolicy = Session['onNoAnswer'];

export interface SessionFactory {
  /** Resolve what happens when nobody answers; refuses a deadlocking policy. */
  resolveNoAnswer(adapter: AgentAdapter, init: CreateSession): NoAnswerPolicy;
  /** A fresh `starting` session. Not yet stored or published. */
  build(adapter: AgentAdapter, init: CreateSession, workspaceId: string, onNoAnswer: NoAnswerPolicy): Session;
}

export interface FactoryDeps {
  store: Store;
  policy: PolicyEngine;
  defaultOnNoAnswer: NoAnswerPolicy;
  now: () => number;
}

export function createSessionFactory(deps: FactoryDeps): SessionFactory {
  const { store, policy, now } = deps;
  let counter = 0;

  // Never reuse an id that already exists on disk. `counter` restarts at 0 in
  // every process, so colliding with a persisted session would silently mean
  // "resume that old conversation" — which is how a one-shot `dirijen run`
  // inherited a stranger's context (found by running it twice).
  const nextId = (): string => {
    let id: string;
    do {
      counter += 1;
      id = `ses_${counter}`;
    } while (store.getSession(id));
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

    build(adapter, init, workspaceId, onNoAnswer) {
      const mcpServers = init.mcpServers && init.mcpServers.length > 0 ? init.mcpServers : undefined;
      return {
        id: nextId(),
        adapterId: adapter.id,
        workspaceId,
        parentSessionId: init.parentSessionId ?? null,
        cwd: init.cwd,
        title: init.title,
        // A title the caller chose outranks one the harness suggests later.
        ...(init.title ? { titleSource: 'user' as const } : {}),
        state: 'starting',
        nativeId: null,
        resumeArgv: null,
        forkFrom: null,
        commands: [],
        availableModes: [],
        ...(mcpServers ? { mcpServers } : {}),
        model: init.model,
        permissionMode: init.permissionMode,
        createdAt: now(),
        updatedAt: now(),
        lastSeq: 0,
        pendingAttention: [],
        seen: false,
        generation: 0,
        preAuthorized: !adapter.attention.structured,
        onNoAnswer,
        preAuthorize: init.onNoAnswer === 'allow_once' ? { allow: [], deny: [] } : null,
      };
    },
  };
}
