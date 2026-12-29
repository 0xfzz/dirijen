import type { Session } from '@dirijen/protocol';

/** Complete, synthetic Session value for store recovery and interleaving tests. */
export function session(title: string, updatedAt: number, id = 's1'): Session {
  return {
    id,
    adapterId: 'synthetic',
    parentSessionId: null,
    cwd: '/workspace',
    title,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 0,
    updatedAt,
    lastSeq: 0,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}
