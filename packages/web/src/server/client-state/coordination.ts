/**
 * Read-only coordination adapter exposed to server plugins, with a late-bound
 * coordination service reference owned by the client-state instance.
 */

import {
  type Address,
  type CoordService,
  coordinatorDriveClaims,
  createInProcessCoordination,
  type ParticipantId,
  type ParticipantState,
  participantAddress,
} from '@dirijen/coordination';
import type { PluginCoordinationDrive, PluginCoordinationView } from '@dirijen/web-sdk/server';

export interface CoordinationAdapter {
  readonly view: PluginCoordinationView;
  /** Capability-checked by the plugin context; every call acts as the named run's coordinator. */
  readonly drive: PluginCoordinationDrive;
  setService(service: CoordService): void;
}

export function createCoordinationAdapter(): CoordinationAdapter {
  let coordServiceRef: CoordService | null = null;

  const view: PluginCoordinationView = {
    async catalog(opts) {
      if (coordServiceRef === null) return [];
      const entries = await coordServiceRef.catalog.list(opts);
      return entries.map((entry) => ({ ...entry }));
    },
    async participants(filter) {
      if (coordServiceRef === null) return [];
      const list = await coordServiceRef.participants.list(
        filter
          ? {
              ...(filter.rootId !== undefined ? { rootId: filter.rootId as ParticipantId } : {}),
              ...(filter.parentId !== undefined ? { parentId: filter.parentId as ParticipantId | null } : {}),
              ...(filter.role !== undefined ? { role: filter.role } : {}),
              ...(filter.state !== undefined ? { state: filter.state as ParticipantState } : {}),
            }
          : undefined,
      );
      return list.map((item) => ({ ...item }));
    },
    async messagesForSession(sessionId) {
      if (coordServiceRef === null) return [];
      const participant = coordServiceRef.store.getParticipantBySessionId(sessionId);
      if (participant === null) return [];
      const msgs = await coordServiceRef.mailbox.inbox({
        to: participant.address,
        rootId: participant.rootId,
      });
      return msgs.map((msg) => ({ ...msg }));
    },
    async delegations(sessionId) {
      return coordServiceRef === null ? [] : coordServiceRef.delegations.list(sessionId);
    },
    async runs(filter) {
      if (coordServiceRef === null) return [];
      const list = await coordServiceRef.runs.list(filter);
      return list.map((run) => ({ ...run }));
    },
    async getRun(id) {
      if (coordServiceRef === null) return undefined;
      const run = await coordServiceRef.runs.get(id as ParticipantId);
      return run ?? undefined;
    },
    async stateEntries(rootId, opts) {
      if (coordServiceRef === null) return [];
      const entries = await coordServiceRef.state.list(rootId as ParticipantId, opts);
      return entries.map((entry) => ({ ...entry }));
    },
    async channelMessages(rootId, slug, opts) {
      if (coordServiceRef === null) return [];
      const list = coordServiceRef.store.listMessages({
        rootId: rootId as ParticipantId,
        ...(slug !== undefined && slug !== '' ? { to: `channel:${slug}` as Address } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      });
      const filtered =
        slug !== undefined && slug !== ''
          ? list
          : list.filter((msg) => typeof msg.to === 'string' && msg.to.startsWith('channel:'));
      return filtered.map((msg) => ({ ...msg }));
    },
    async journal(opts) {
      if (coordServiceRef === null) return [];
      const res = await coordServiceRef.journal.read({
        ...(opts?.rootId !== undefined ? { rootId: opts.rootId as ParticipantId } : {}),
        ...(opts?.afterSeq !== undefined ? { afterSeq: opts.afterSeq } : {}),
        ...(opts?.beforeSeq !== undefined ? { beforeSeq: opts.beforeSeq } : {}),
        ...(opts?.types !== undefined ? { types: opts.types } : {}),
        ...(opts?.subjectId !== undefined ? { subjectId: opts.subjectId } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      });
      return res.events.map((event) => ({ ...event }));
    },
  };

  const portFor = () => {
    if (coordServiceRef === null) throw new Error('coordination is not available in this host');
    return createInProcessCoordination(coordServiceRef, { spawnClaims: coordinatorDriveClaims });
  };
  const seat = (rootId: string): Address => participantAddress(rootId as ParticipantId);

  const drive: PluginCoordinationDrive = {
    async openRun(input) {
      const run = await portFor().openRun({
        cwd: input.cwd,
        ...(input.id !== undefined ? { id: input.id as ParticipantId } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
      });
      return { ...run };
    },
    async closeRun(rootId, state) {
      return { ...(await portFor().closeRun(rootId as ParticipantId, state)) };
    },
    async spawn(input) {
      // Only catalog-consumer fields are forwarded: no adapter/model, caps, scopes or env.
      const participant = await portFor().spawn({
        profileId: input.profileId,
        cwd: input.cwd,
        role: input.role,
        brief: input.brief,
        rootId: input.rootId as ParticipantId,
        parentId: (input.parentId ?? input.rootId) as ParticipantId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn as readonly ParticipantId[] } : {}),
        ...(input.workspaceMode !== undefined ? { workspaceMode: input.workspaceMode } : {}),
      });
      return { ...participant };
    },
    async send(input) {
      const message = await portFor().send({
        from: seat(input.rootId),
        to: input.to as Address,
        rootId: input.rootId as ParticipantId,
        kind: input.kind ?? 'instruction',
        body: input.body,
        ...(input.wake === false ? { wake: false } : {}),
      });
      return { ...message };
    },
    async ask(input) {
      const answer = await portFor().ask({
        from: seat(input.rootId),
        to: input.to as Address,
        rootId: input.rootId as ParticipantId,
        body: input.body,
        ...(input.options !== undefined ? { options: input.options } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
      return answer === null ? null : { ...answer };
    },
    async receive(input) {
      const message = await portFor().receive({
        to: seat(input.rootId),
        rootId: input.rootId as ParticipantId,
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
      return message === null ? null : { ...message };
    },
    async join(rootId, ids, opts) {
      const joined = await portFor().join(ids as readonly ParticipantId[], {
        rootId: rootId as ParticipantId,
        ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      });
      return joined.map((participant) => ({ ...participant }));
    },
    async getState(rootId, key) {
      const entry = await portFor().state.get(rootId as ParticipantId, key);
      return entry === null ? null : { ...entry };
    },
    async putState(rootId, key, value, opts) {
      const entry = await portFor().state.put(rootId as ParticipantId, key, value, {
        updatedBy: seat(rootId),
        ...(opts?.expectedVersion !== undefined ? { expectedVersion: opts.expectedVersion } : {}),
      });
      return { ...entry };
    },
  };

  return {
    view,
    drive,
    setService(service) {
      coordServiceRef = service;
    },
  };
}
