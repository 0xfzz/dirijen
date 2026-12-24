import { isChannelAddress, participantAddress } from '../address.ts';
import { isDescendant } from '../authority-descendant.ts';
import {
  CoordError,
  type CoordMessage,
  type IntegrateStrategy,
  type ParticipantArtifact,
  type ParticipantId,
  type ParticipantState,
} from '../types.ts';
import {
  actorAddress,
  assertSameRoot,
  coercedInboxTo,
  paramBoolean,
  paramNumber,
  paramRecord,
  paramString,
  paramStringArray,
  resolvedRootId,
  resolveRecipient,
  resolveTargetParticipant,
} from './params.ts';
import type { CoordMethodDef } from './types.ts';

export const COORD_PARTICIPANT_METHODS: Readonly<Record<string, CoordMethodDef>> = {
  'participants.attach': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      const role = paramString(params, 'role', { required: true });
      if (!role) throw new CoordError('INVALID_STATE', "missing 'role'");
      const sessionId = paramString(params, 'sessionId');
      const cwd = paramString(params, 'cwd');
      const name = paramString(params, 'name');
      const requestedRootId = paramString(params, 'rootId') as ParticipantId | undefined;
      const rootId = claims.kind === 'coordinator' ? (requestedRootId ?? claims.rootId) : claims.rootId;
      const parentId = paramString(params, 'parentId') as ParticipantId | undefined;
      const parentSessionId = paramString(params, 'parentSessionId');
      const autoSettleRaw = paramString(params, 'autoSettle');
      const autoSettle = autoSettleRaw === 'explicit_only' ? 'explicit_only' : undefined;
      return ctx.service.participants.attach(
        {
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
          role,
          ...(name !== undefined ? { name } : {}),
          rootId,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(parentSessionId !== undefined ? { parentSessionId } : {}),
          ...(autoSettle !== undefined ? { autoSettle } : {}),
        },
        claims,
      );
    },
  },

  'participants.cancel': {
    scope: null,
    async handle(params, claims, ctx) {
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      ctx.service.authority.authorize(claims, {
        scope: target.id === claims.subjectId ? 'cancel-self' : 'cancel-child',
        target: { participantId: target.id, parentId: target.parentId },
      });
      const reason = paramString(params, 'reason');
      const cascade = paramBoolean(params, 'cascade') ?? false;
      await ctx.service.participants.cancel(target.id, reason, { cascade });
      return ctx.service.store.getParticipant(target.id);
    },
  },

  'participants.progress': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const body = paramString(params, 'body', { required: true });
      if (!body) throw new CoordError('INVALID_STATE', "missing 'body'");
      const to =
        claims.parentId !== null ? participantAddress(claims.parentId) : participantAddress(claims.rootId);
      return ctx.service.mailbox.send({
        from: actorAddress(claims),
        to,
        rootId: claims.rootId,
        kind: 'progress',
        body,
      });
    },
  },

  'participants.report': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const outcomeRaw = paramString(params, 'outcome', { required: true });
      if (outcomeRaw !== 'succeeded' && outcomeRaw !== 'failed' && outcomeRaw !== 'blocked') {
        throw new CoordError('INVALID_STATE', "outcome must be 'succeeded', 'failed', or 'blocked'");
      }
      const summary = paramString(params, 'summary', { required: true });
      if (!summary) throw new CoordError('INVALID_STATE', "missing 'summary'");
      const rawArtifacts = params['artifacts'];
      const artifacts: ParticipantArtifact[] = [];
      if (Array.isArray(rawArtifacts)) {
        for (const item of rawArtifacts) {
          if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>;
            if (typeof rec['label'] === 'string' && typeof rec['path'] === 'string') {
              artifacts.push({ label: rec['label'], path: rec['path'] });
            }
          }
        }
      }
      const to =
        claims.parentId !== null ? participantAddress(claims.parentId) : participantAddress(claims.rootId);
      await ctx.service.mailbox.send({
        from: actorAddress(claims),
        to,
        rootId: claims.rootId,
        kind: 'report',
        body: summary,
      });
      return ctx.service.watch.recordReport({
        participantId: claims.subjectId,
        outcome: outcomeRaw,
        summary,
        ...(artifacts.length > 0 ? { artifacts } : {}),
      });
    },
  },

  'messages.send': {
    scope: 'message',
    async handle(params, claims, ctx) {
      const to = resolveRecipient(params, claims, ctx.service);
      const target = assertSameRoot(claims, to, ctx.service);
      const from = actorAddress(claims);
      const kind = (paramString(params, 'kind', {
        fallback: isChannelAddress(to) ? 'notice' : 'instruction',
      }) ?? 'instruction') as CoordMessage['kind'];
      if (
        claims.kind !== 'coordinator' &&
        (kind === 'escalation' || kind === 'report' || kind === 'answer')
      ) {
        throw new CoordError('UNAUTHORISED', `participants cannot forge '${kind}' messages via send`);
      }
      if (isChannelAddress(to) && (kind === 'escalation' || kind === 'report' || kind === 'answer')) {
        throw new CoordError('INVALID_STATE', `cannot post '${kind}' message to shared channel`);
      }
      const body = paramString(params, 'body', { required: true });
      if (body === undefined) throw new CoordError('INVALID_STATE', "missing 'body'");
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const options = paramStringArray(params, 'options');
      const wake = paramBoolean(params, 'wake') ?? true;
      const onBusyRaw = paramString(params, 'onBusy');
      const onBusy = onBusyRaw === 'steer' ? 'steer' : 'queue';
      const idempotencyKey = paramString(params, 'idempotencyKey');
      const meta = paramRecord(params, 'meta');

      if (
        target !== null &&
        onBusy === 'steer' &&
        claims.kind !== 'coordinator' &&
        target.id !== claims.subjectId &&
        !isDescendant(ctx.service.store, claims.subjectId, target.id)
      ) {
        throw new CoordError('UNAUTHORISED', 'only a coordinator or parent may steer another participant');
      }

      if (
        target !== null &&
        wake &&
        (kind === 'instruction' || kind === 'question') &&
        target.sessionId !== null &&
        target.state === 'cancelled'
      ) {
        throw new CoordError('INVALID_STATE', `cannot wake cancelled participant '${target.id}'`);
      }

      const explicitChannelRoot =
        isChannelAddress(to) && claims.kind === 'coordinator'
          ? (paramString(params, 'rootId') as ParticipantId | undefined)
          : undefined;
      const effectiveRootId = target !== null ? target.rootId : (explicitChannelRoot ?? claims.rootId);
      if (ctx.service.store.countMessagesByRoot(effectiveRootId) >= claims.caps.maxMessagesPerRoot) {
        throw new CoordError(
          'CAP_EXCEEDED',
          `root '${effectiveRootId}' reached maxMessagesPerRoot (${claims.caps.maxMessagesPerRoot})`,
        );
      }

      const msg = await ctx.service.mailbox.send({
        from,
        to,
        rootId: effectiveRootId,
        kind,
        body,
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(options !== undefined ? { options } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      });

      const shouldWake =
        target !== null &&
        wake &&
        (kind === 'instruction' || kind === 'question') &&
        target.sessionId !== null;
      if (shouldWake) {
        if (kind === 'question') {
          await ctx.service.wakeForMessage(msg);
        } else {
          await ctx.service.participants.prompt(target.id, `[message from ${from}] ${body}`, { onBusy });
        }
      }
      return msg;
    },
  },

  'messages.reply': {
    scope: 'message',
    async handle(params, claims, ctx) {
      const messageId = paramString(params, 'messageId', { required: true });
      if (messageId === undefined) throw new CoordError('INVALID_STATE', "missing 'messageId'");
      const answer = paramString(params, 'answer');
      const optionId = paramString(params, 'option');
      const resolvedAnswer = answer ?? optionId;
      if (resolvedAnswer === undefined || resolvedAnswer.trim() === '') {
        throw new CoordError('INVALID_STATE', "missing 'answer' or 'option'");
      }
      const detail = paramString(params, 'detail');
      const question = ctx.service.store.getMessage(messageId as CoordMessage['id']);
      if (question === null) throw new CoordError('MESSAGE_NOT_FOUND', `no message '${messageId}'`);
      if (optionId !== undefined) {
        const validOptionIds = question.meta?.['optionIds'];
        if (
          Array.isArray(validOptionIds) &&
          validOptionIds.length > 0 &&
          !validOptionIds.includes(optionId)
        ) {
          throw new CoordError(
            'INVALID_STATE',
            `invalid option '${optionId}' (expected one of: ${validOptionIds.join(', ')})`,
          );
        }
      }
      if (claims.kind !== 'coordinator') {
        const sender = ctx.service.store.getParticipantByAddress(question.from);
        if (question.kind === 'escalation') {
          if (sender?.id === claims.subjectId) {
            throw new CoordError('UNAUTHORISED', 'a participant cannot answer its own escalation');
          }
          if (question.meta?.['delegatedAllowed'] === false) {
            throw new CoordError(
              'UNAUTHORISED',
              'escalation requires coordinator or human authority (delegation policy)',
            );
          }
        }
        const self = actorAddress(claims);
        const addressedToSelf = question.to === self;
        const fromDescendant =
          sender !== null && isDescendant(ctx.service.store, claims.subjectId, sender.id);
        const participatedInThread =
          question.kind === 'question' &&
          question.threadId !== undefined &&
          question.rootId === claims.rootId &&
          (sender === null || sender.rootId === claims.rootId) &&
          (ctx.service.store.listMessages({
            rootId: claims.rootId,
            threadId: question.threadId,
            from: self,
            limit: 1,
          }).length > 0 ||
            ctx.service.store.listMessages({
              rootId: claims.rootId,
              threadId: question.threadId,
              to: self,
              limit: 1,
            }).length > 0);
        if (!addressedToSelf && !fromDescendant && !participatedInThread) {
          throw new CoordError('UNAUTHORISED', 'message is not addressed to this participant');
        }
      }

      if (question.kind === 'escalation' && ctx.service.attention !== undefined) {
        const attentionKind = question.meta?.['attentionKind'];
        const outcome =
          optionId !== undefined || attentionKind !== 'question'
            ? ({ type: 'selected', optionId: optionId ?? resolvedAnswer } as const)
            : ({ type: 'answers', values: { answer: resolvedAnswer } } as const);
        await ctx.service.attention.resolve(question.id, outcome);
        return ctx.service.store.getMessage(question.id);
      }

      return ctx.service.mailbox.reply(messageId as CoordMessage['id'], {
        answer: resolvedAnswer,
        ...(detail !== undefined ? { detail } : {}),
        from: actorAddress(claims),
      });
    },
  },

  'messages.inbox': {
    scope: 'inbox',
    async handle(params, claims, ctx) {
      const to = coercedInboxTo(params, claims);
      const targetParticipant = isChannelAddress(to) ? null : ctx.service.store.getParticipantByAddress(to);
      const rootId = resolvedRootId(params, claims) ?? targetParticipant?.rootId ?? claims.rootId;
      const afterSeq = paramNumber(params, 'afterSeq');
      const status = paramStringArray(params, 'status');
      const kind = paramStringArray(params, 'kind');
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const limit = paramNumber(params, 'limit');
      const markDelivered = paramBoolean(params, 'markDelivered');
      return ctx.service.mailbox.inbox({
        to,
        ...(rootId !== undefined ? { rootId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(status !== undefined ? { status: status as readonly CoordMessage['status'][] } : {}),
        ...(kind !== undefined ? { kind: kind as readonly CoordMessage['kind'][] } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(markDelivered !== undefined ? { markDelivered } : {}),
      });
    },
  },

  'messages.wait': {
    scope: 'inbox',
    async handle(params, claims, ctx) {
      const to = coercedInboxTo(params, claims);
      const targetParticipant = isChannelAddress(to) ? null : ctx.service.store.getParticipantByAddress(to);
      const rootId = resolvedRootId(params, claims) ?? targetParticipant?.rootId ?? claims.rootId;
      const afterSeq = paramNumber(params, 'afterSeq');
      const kind = paramStringArray(params, 'kind');
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const timeoutMs = paramNumber(params, 'timeoutMs');
      return ctx.service.mailbox.waitForMessage({
        to,
        ...(rootId !== undefined ? { rootId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(kind !== undefined ? { kind: kind as readonly CoordMessage['kind'][] } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      });
    },
  },

  'state.get': {
    scope: 'state-read',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      return ctx.service.state.get(rootId, key);
    },
  },

  'state.put': {
    scope: 'state-write',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const expectedVersion = paramNumber(params, 'expectedVersion');
      return ctx.service.state.put(rootId, key, params['value'], {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        updatedBy: actorAddress(claims),
      });
    },
  },

  'state.list': {
    scope: 'state-read',
    async handle(params, claims, ctx) {
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const prefix = paramString(params, 'prefix');
      const limit = paramNumber(params, 'limit');
      return ctx.service.state.list(rootId, {
        ...(prefix !== undefined ? { prefix } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    },
  },

  'state.delete': {
    scope: 'state-write',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const expectedVersion = paramNumber(params, 'expectedVersion');
      const deleted = await ctx.service.state.delete(rootId, key, {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        updatedBy: actorAddress(claims),
      });
      return { deleted };
    },
  },

  'workspace.diff': {
    scope: 'workspace-diff',
    async handle(params, claims, ctx) {
      if (!ctx.service.workspace) {
        throw new CoordError('WORKTREE_UNAVAILABLE', 'workspace port is not configured');
      }
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      if (claims.kind !== 'coordinator') {
        const caller = ctx.service.store.getParticipant(claims.subjectId);
        const explicitlyGranted =
          target.rootId === claims.rootId && caller?.inspectParticipantIds?.includes(target.id) === true;
        if (!explicitlyGranted) {
          ctx.service.authority.authorize(claims, {
            scope: 'workspace-diff',
            target: { participantId: target.id, parentId: target.parentId },
          });
        }
      }
      const lease = target.workspace ?? ctx.service.store.getWorkspaceByParticipant(target.id);
      if (!lease) {
        throw new CoordError('WORKTREE_UNAVAILABLE', `participant '${target.id}' has no isolated workspace`);
      }
      const stat = paramBoolean(params, 'stat');
      return ctx.service.workspace.diff(lease, stat !== undefined ? { stat } : undefined);
    },
  },

  'workspace.integrate': {
    scope: 'workspace-integrate',
    async handle(params, claims, ctx) {
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      if (claims.kind !== 'coordinator') {
        ctx.service.authority.authorize(claims, {
          scope: 'workspace-integrate',
          target: { participantId: target.id, parentId: target.parentId },
        });
      }
      const strategyRaw = paramString(params, 'strategy', { required: true });
      if (
        strategyRaw !== 'merge' &&
        strategyRaw !== 'patch' &&
        strategyRaw !== 'cherry-pick' &&
        strategyRaw !== 'discard'
      ) {
        throw new CoordError('INVALID_STATE', "strategy must be 'merge'|'patch'|'cherry-pick'|'discard'");
      }
      const strategy: IntegrateStrategy = strategyRaw;
      const keepConflict = paramBoolean(params, 'keepConflict');
      const keepWorktree = paramBoolean(params, 'keepWorktree');
      const dryRun = paramBoolean(params, 'dryRun');

      return ctx.service.integrateWorkspace(target.id, {
        strategy,
        ...(keepConflict !== undefined ? { keepConflict } : {}),
        ...(keepWorktree !== undefined ? { keepWorktree } : {}),
        ...(dryRun !== undefined ? { dryRun } : {}),
      });
    },
  },

  'coord.status': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const rootId = resolvedRootId(params, claims);
      const roleFilter = paramString(params, 'role');
      const stateFilter = paramString(params, 'state') as ParticipantState | undefined;
      const participants = ctx.service.store.listParticipants({
        ...(rootId !== undefined ? { rootId } : {}),
        ...(roleFilter !== undefined ? { role: roleFilter } : {}),
        ...(stateFilter !== undefined ? { state: stateFilter } : {}),
      });
      const pendingQuestions = ctx.service.store.listMessages({
        ...(rootId !== undefined ? { rootId } : {}),
        status: ['pending', 'delivered'],
        kind: ['question', 'escalation'],
      });
      return {
        headSeq: ctx.service.store.headSeq(),
        participants,
        pendingQuestions,
      };
    },
  },
};
