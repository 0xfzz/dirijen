/**
 * Read-only coordination adapter exposed to server plugins, with a late-bound
 * coordination service reference owned by the client-state instance.
 */

import type { Address, CoordService, ParticipantId, ParticipantState } from '@dirijen/coordination';
import type { PluginCoordinationView } from '@dirijen/web-sdk/server';

export interface CoordinationAdapter {
  readonly view: PluginCoordinationView;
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

  return {
    view,
    setService(service) {
      coordServiceRef = service;
    },
  };
}
