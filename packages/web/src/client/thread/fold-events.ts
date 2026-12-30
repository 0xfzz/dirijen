/**
 * Live-fold event appliers extracted from `fold.ts` so the folder facade stays small.
 */
import type { Block, Message, MessageRole } from '@dirijen/web-sdk';
import { finalizeToolBlockActivity, foldDiffIntoToolBlock, mergeToolCallBlock } from '@dirijen/web-sdk';
import type { AgentEvent, RuntimeEvent, Where } from './fold-types.ts';

type CompactionBlock = Extract<Block, { type: 'compaction' }>;
type OpenedCompaction = { message: Message; index: number; blockIndex: number; block: CompactionBlock };

export interface FoldEventsDeps {
  readonly messages: Message[];
  readonly open: Map<string, number>;
  readonly turnStart: Map<string, number>;
  readonly clearDirty: () => void;
  readonly setModel: (value: string | undefined) => void;
  readonly authorKey: (turnId?: string, agentId?: string) => string;
  readonly appendText: (message: Message, kind: 'text' | 'thinking', text: string) => void;
  readonly assistantFor: (where: Where) => Message;
  readonly closeMain: (turnId?: string) => void;
  readonly findSubagentBlock: (agentId: string) => Extract<Block, { type: 'subagent' }> | undefined;
  readonly findTaskBlock: (taskId: string) => Extract<Block, { type: 'task' }> | undefined;
  readonly findToolBlock: (id: string) => Extract<Block, { type: 'tool_call' }> | undefined;
  readonly mergeUsage: (message: Message, usage: Record<string, unknown>) => void;
  readonly openCompaction: () => OpenedCompaction | undefined;
  readonly push: (where: Where, role: MessageRole) => { index: number; message: Message };
  readonly removeLocalMatching: (
    text: string,
    clientRequestId?: string,
    serverAttachments?: Message['attachments'],
  ) => void;
  readonly settleAttention: (requestId: string, outcome: unknown) => void;
  readonly touchBlockAt: <T extends Block>(message: Message, blockIndex: number) => T;
  readonly touchMessage: (index: number) => Message;
}

export function createFoldEvents(deps: FoldEventsDeps) {
  const {
    messages,
    open,
    turnStart,
    clearDirty,
    setModel,
    authorKey,
    appendText,
    assistantFor,
    closeMain,
    findSubagentBlock,
    findTaskBlock,
    findToolBlock,
    mergeUsage,
    openCompaction,
    push,
    removeLocalMatching,
    settleAttention,
    touchBlockAt,
    touchMessage,
  } = deps;

  /** True when a server-authored message (not a synthetic local echo) owns this seq. */
  function hasAuthoritativeMessageAtSeq(seq: number): boolean {
    return messages.some((candidate) => !candidate.id.startsWith('local_') && candidate.seq === seq);
  }

  function applyRuntime(event: RuntimeEvent, where: Where): void {
    switch (event.type) {
      case 'session.created':
      case 'session.deleted': {
        messages.splice(0, messages.length);
        open.clear();
        turnStart.clear();
        clearDirty();
        setModel(undefined);
        return;
      }
      case 'prompt.submitted': {
        const enriched = event as typeof event & {
          attachments?: Message['attachments'];
          sessionMentions?: Message['sessionMentions'];
          promptReferences?: Message['promptReferences'];
          coordinationTargets?: Message['coordinationTargets'];
          syntheticText?: boolean;
        };
        removeLocalMatching(event.text, event.clientRequestId, enriched.attachments);
        turnStart.set(event.turnId, where.seq);
        // Idempotent by seq: the seed snapshot already carries this user
        // message (seq = the prompt's own), so a replayed or double-applied
        // submission must not stack a second bubble under it.
        if (hasAuthoritativeMessageAtSeq(where.seq)) return;
        const { message } = push({ ...where, turnId: event.turnId, agentId: undefined }, 'user');
        message.blocks.push({ type: 'text', text: event.text });
        if (Array.isArray(enriched.attachments) && enriched.attachments.length > 0) {
          message.attachments = enriched.attachments;
        }
        if (Array.isArray(enriched.sessionMentions) && enriched.sessionMentions.length > 0) {
          message.sessionMentions = enriched.sessionMentions;
        }
        if (Array.isArray(enriched.promptReferences) && enriched.promptReferences.length > 0) {
          message.promptReferences = enriched.promptReferences;
        }
        if (Array.isArray(enriched.coordinationTargets) && enriched.coordinationTargets.length > 0) {
          message.coordinationTargets = enriched.coordinationTargets;
        }
        if (enriched.syntheticText) {
          message.syntheticText = true;
        }
        open.clear();
        setModel(event.model);
        return;
      }
      case 'prompt.dropped': {
        removeLocalMatching(event.text, event.clientRequestId);
        if (hasAuthoritativeMessageAtSeq(where.seq)) return;
        const { message } = push({ ...where, turnId: undefined, agentId: undefined }, 'system');
        const notice = `Queued prompt was not run (${event.reason}):\n${event.text}`;
        message.blocks.push({ type: 'notice', level: 'warning', message: notice });
        return;
      }
      case 'steer.sent': {
        const enrichedSteer = event as typeof event & {
          attachments?: Message['attachments'];
          sessionMentions?: Message['sessionMentions'];
          promptReferences?: Message['promptReferences'];
          coordinationTargets?: Message['coordinationTargets'];
          syntheticText?: boolean;
        };
        removeLocalMatching(event.text, event.clientRequestId, enrichedSteer.attachments);
        if (hasAuthoritativeMessageAtSeq(where.seq)) return;
        const { message } = push({ ...where, turnId: event.turnId, agentId: undefined }, 'user');
        message.blocks.push({ type: 'text', text: event.text });
        if (Array.isArray(enrichedSteer.attachments) && enrichedSteer.attachments.length > 0) {
          message.attachments = enrichedSteer.attachments;
        }
        if (Array.isArray(enrichedSteer.sessionMentions) && enrichedSteer.sessionMentions.length > 0) {
          message.sessionMentions = enrichedSteer.sessionMentions;
        }
        if (Array.isArray(enrichedSteer.promptReferences) && enrichedSteer.promptReferences.length > 0) {
          message.promptReferences = enrichedSteer.promptReferences;
        }
        if (
          Array.isArray(enrichedSteer.coordinationTargets) &&
          enrichedSteer.coordinationTargets.length > 0
        ) {
          message.coordinationTargets = enrichedSteer.coordinationTargets;
        }
        if (enrichedSteer.syntheticText) {
          message.syntheticText = true;
        }
        closeMain(event.turnId);
        return;
      }
      case 'session.rolledBack': {
        const cut = turnStart.get(event.turnId);
        if (cut === undefined) return;
        const kept = messages.filter((message) => message.seq < cut);
        messages.splice(0, messages.length, ...kept);
        open.clear();
        for (const [turnId, seq] of turnStart) {
          if (seq >= cut) turnStart.delete(turnId);
        }
        return;
      }
      case 'attention.answered':
        settleAttention(event.requestId, event.outcome);
        return;
      case 'attention.expired':
        settleAttention(event.requestId, { type: 'cancelled' });
        return;
      case 'recall.applied': {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const candidate = messages[index];
          if (candidate === undefined) continue;
          if (candidate.role !== 'user' || candidate.turnId !== event.turnId) continue;
          const updated = touchMessage(index);
          updated.recall = {
            query: event.query,
            scope: event.scope,
            references: event.references,
            latencyMs: event.latencyMs,
            redactionCount: event.redactionCount,
          };
          return;
        }
        return;
      }
      // Every other runtime event is session bookkeeping, not conversation.
      default:
        return;
    }
  }

  function applyAgent(event: AgentEvent, where: Where): void {
    switch (event.type) {
      case 'session.started': {
        if (event.model === undefined) return;
        setModel(event.model);
        const mainIndex = open.get(authorKey(where.turnId, undefined));
        if (mainIndex !== undefined && messages[mainIndex] !== undefined) {
          touchMessage(mainIndex).model = event.model;
        }
        return;
      }
      case 'turn.started':
        if (where.agentId === undefined) closeMain(where.turnId);
        return;
      case 'text.delta':
        appendText(assistantFor(where), 'text', event.text);
        return;
      case 'thinking.delta':
        appendText(assistantFor(where), 'thinking', event.text);
        return;
      case 'tool.call': {
        const existing = findToolBlock(event.id);
        if (existing !== undefined) {
          mergeToolCallBlock(existing, {
            ...(event.name !== '' ? { name: event.name } : {}),
            input: event.input,
            title: event.title,
            kind: event.kind,
            locations: event.locations,
            activity: event.activity,
          });
          return;
        }
        const block: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: event.id,
          name: event.name,
          status: 'in_progress',
          ...(event.input !== undefined ? { input: event.input } : {}),
          ...(event.title !== undefined && event.title !== '' ? { title: event.title } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
          ...(event.locations !== undefined && event.locations.length > 0
            ? { locations: event.locations }
            : {}),
        };
        mergeToolCallBlock(block, { activity: event.activity });
        assistantFor(where).blocks.push(block);
        return;
      }
      case 'tool.progress': {
        const block = findToolBlock(event.id);
        if (block !== undefined) {
          block.output = (block.output ?? '') + event.output;
          block.activity = finalizeToolBlockActivity(block);
          return;
        }
        const created: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: event.id,
          name: event.id,
          status: 'in_progress',
          output: event.output,
        };
        created.activity = finalizeToolBlockActivity(created);
        assistantFor(where).blocks.push(created);
        return;
      }
      case 'tool.result': {
        const block = findToolBlock(event.id);
        if (block !== undefined) {
          mergeToolCallBlock(block, {
            name: event.name,
            input: event.input,
            title: event.title,
            kind: event.kind,
            locations: event.locations,
            activity: event.activity,
            status: event.status,
            result: event.result,
          });
          return;
        }
        const created: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: event.id,
          name: event.name ?? event.title ?? event.id,
          status: event.status,
          ...(event.title !== undefined && event.title !== '' ? { title: event.title } : {}),
          ...(event.input !== undefined ? { input: event.input } : {}),
          ...(event.result !== undefined ? { result: event.result } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
          ...(event.locations !== undefined && event.locations.length > 0
            ? { locations: event.locations }
            : {}),
        };
        mergeToolCallBlock(created, { activity: event.activity });
        assistantFor(where).blocks.push(created);
        return;
      }
      case 'diff': {
        if (event.toolId !== undefined) {
          const owner = findToolBlock(event.toolId);
          if (owner !== undefined) {
            foldDiffIntoToolBlock(owner, event);
            return;
          }
        }
        assistantFor(where).blocks.push({
          type: 'diff',
          path: event.path,
          ...(event.toolId !== undefined ? { toolId: event.toolId } : {}),
          ...(event.change !== undefined ? { change: event.change } : {}),
          ...(event.unified !== undefined ? { unified: event.unified } : {}),
        });
        return;
      }
      case 'subagent.started': {
        // One lifetime may be announced twice (mirrors core's projector):
        // fold the repeat into its block instead of stacking a second one.
        const existing = findSubagentBlock(event.agentId);
        if (existing) {
          if (event.parentToolId !== undefined) existing.parentToolId = event.parentToolId;
          if (event.title !== undefined) existing.title = event.title;
          existing.status = 'running';
          return;
        }
        assistantFor({ ...where, agentId: undefined }).blocks.push({
          type: 'subagent',
          agentId: event.agentId,
          status: 'running',
          ...(event.parentToolId !== undefined ? { parentToolId: event.parentToolId } : {}),
          ...(event.title !== undefined ? { title: event.title } : {}),
        });
        return;
      }
      case 'subagent.finished':
        for (let index = 0; index < messages.length; index += 1) {
          const candidate = messages[index];
          if (candidate === undefined) continue;
          const hasMatch = candidate.blocks.some(
            (block) => block.type === 'subagent' && block.agentId === event.agentId,
          );
          if (!hasMatch) continue;
          const updated = touchMessage(index);
          for (let bi = 0; bi < updated.blocks.length; bi += 1) {
            const block = updated.blocks[bi];
            if (block?.type === 'subagent' && block.agentId === event.agentId) {
              touchBlockAt<Extract<Block, { type: 'subagent' }>>(updated, bi).status = event.status;
            }
          }
        }
        return;
      case 'task.started':
        assistantFor(where).blocks.push({
          type: 'task',
          taskId: event.taskId,
          status: 'running',
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
        });
        return;
      case 'task.updated': {
        const block = findTaskBlock(event.taskId);
        if (block === undefined) return;
        if (event.title !== undefined) block.title = event.title;
        if (event.output !== undefined) block.output = (block.output ?? '') + event.output;
        return;
      }
      case 'task.finished': {
        let closedRunning = false;
        for (let index = 0; index < messages.length; index += 1) {
          const candidate = messages[index];
          if (candidate === undefined) continue;
          const hasRunning = candidate.blocks.some(
            (block) => block.type === 'task' && block.taskId === event.taskId && block.status === 'running',
          );
          if (!hasRunning) continue;
          const updated = touchMessage(index);
          for (let bi = 0; bi < updated.blocks.length; bi += 1) {
            const block = updated.blocks[bi];
            if (block?.type === 'task' && block.taskId === event.taskId && block.status === 'running') {
              touchBlockAt<Extract<Block, { type: 'task' }>>(updated, bi).status = event.status;
              closedRunning = true;
            }
          }
        }
        if (!closedRunning) {
          const block = findTaskBlock(event.taskId);
          if (block !== undefined) block.status = event.status;
        }
        return;
      }
      case 'plan':
        assistantFor(where).blocks.push({
          type: 'plan',
          steps: event.steps.map((step) => ({
            title: step.title,
            ...(step.status !== undefined ? { status: step.status } : {}),
          })),
          ...(event.title !== undefined ? { title: event.title } : {}),
        });
        return;
      case 'compaction': {
        // The outcome lands on the block the start opened, not under it.
        const started = event.status === 'started' ? undefined : openCompaction();
        if (started !== undefined) {
          const message = touchMessage(started.index);
          const block = touchBlockAt<CompactionBlock>(message, started.blockIndex);
          block.status = event.status;
          if (event.tokensBefore !== undefined) block.tokensBefore = event.tokensBefore;
          if (event.tokensAfter !== undefined) block.tokensAfter = event.tokensAfter;
          // A usage reading emitted while the compaction was in flight measures
          // the pre-compaction context. The outcome is the newest fact, so move
          // the divider after it; otherwise the meter resurrects that reading.
          if (started.blockIndex < message.blocks.length - 1) {
            message.blocks.splice(started.blockIndex, 1);
            message.blocks.push(block);
          }
          return;
        }
        assistantFor(where).blocks.push({
          type: 'compaction',
          status: event.status,
          ...(event.tokensBefore !== undefined ? { tokensBefore: event.tokensBefore } : {}),
          ...(event.tokensAfter !== undefined ? { tokensAfter: event.tokensAfter } : {}),
        });
        return;
      }
      case 'notice':
        assistantFor(where).blocks.push({ type: 'notice', level: event.level, message: event.message });
        return;
      case 'retry':
        assistantFor(where).blocks.push({
          type: 'retry',
          attempt: event.attempt,
          reason: event.reason,
          willRetry: event.willRetry,
        });
        return;
      case 'permission.request':
        assistantFor(where).blocks.push({
          type: 'attention',
          requestId: event.request.id,
          kind: event.request.kind,
          title: event.request.title,
          at: event.request.createdAt,
          ...(event.request.detail !== undefined ? { detail: event.request.detail } : {}),
          ...(event.request.options !== undefined ? { options: event.request.options } : {}),
          ...(event.request.questions !== undefined ? { questions: event.request.questions } : {}),
        });
        return;
      case 'usage': {
        const { type: _type, ...usage } = event;
        mergeUsage(assistantFor(where), usage as Record<string, unknown>);
        return;
      }
      case 'turn.completed': {
        // A cancelled turn's final usage is not a new measurement (the harness
        // often reports zeros with its abort) — mirror core/patchSessionFromEvent.
        if (event.usage !== undefined && event.stopReason !== 'cancelled') {
          mergeUsage(assistantFor(where), { ...event.usage });
        }
        if (where.agentId === undefined) closeMain(where.turnId);
        return;
      }
      case 'error':
        assistantFor(where).blocks.push({
          type: 'error',
          message: event.message,
          ...(event.code !== undefined ? { code: event.code } : {}),
          ...(event.failureClass !== undefined ? { failureClass: event.failureClass } : {}),
        });
        return;
      default:
        // `raw`, `state`, `commands`, `config`, `suggestions`, `quota`,
        // `session.info`: not part of the conversation.
        return;
    }
  }

  return { applyRuntime, applyAgent };
}
