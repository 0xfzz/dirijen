import { channelAddress } from '../address.ts';
import { isTerminalParticipantState } from '../participant/fsm.ts';
import type { CostTier, Participant, ParticipantId } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import {
  closeRecipeRun,
  RECIPE_DEFAULT_TIMEOUTS,
  type RecipeAskHandlers,
  recipeNow,
  resolveRecipeDeadline,
  startRecipeRun,
  waitForRecipeEvent,
} from './run-context.ts';
import type { RecipePorts } from './types.ts';

export interface CouncilInput extends RecipeAskHandlers {
  readonly cwd: string;
  readonly topic: string;
  readonly capabilities: readonly string[];
  readonly peerCount: number;
  readonly rounds?: number;
  readonly maxCostTier?: CostTier;
  readonly settlePeersOnExit?: boolean;
  readonly timeoutMs?: number;
  readonly deadlineAt?: number;
  readonly now?: () => number;
}

export interface CouncilResult {
  readonly rootId: ParticipantId;
  readonly threadId: string;
  readonly channel: string;
  readonly peers: readonly Participant[];
}

export async function runCouncil(ports: RecipePorts, input: CouncilInput): Promise<CouncilResult> {
  const now = recipeNow(input);
  const deadline = resolveRecipeDeadline(now, input, RECIPE_DEFAULT_TIMEOUTS.council);
  const threadId = `council_${now().toString(36)}`;
  const channel = channelAddress(`council-${threadId}`);
  const { rootId, ownedRunId } = await startRecipeRun(ports, {
    cwd: input.cwd,
    kind: 'council',
    title: input.topic,
    deadlineAt: deadline.deadlineAt,
  });

  const selectedProfiles: string[] = [];
  const peers: Participant[] = [];
  try {
    for (let i = 0; i < input.peerCount; i += 1) {
      const profile = await ports.catalog.recommend(
        {
          capabilities: input.capabilities,
          maxCostTier: input.maxCostTier ?? 'standard',
          excludeProfiles: selectedProfiles,
        },
        { cwd: input.cwd },
      );
      selectedProfiles.push(profile.id);
      const peer = await ports.participants.spawn({
        profileId: profile.id,
        ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        cwd: input.cwd,
        rootId,
        role: `council-peer-${i + 1}`,
        name: `peer-${i + 1}`,
        brief: [
          `Council topic: ${input.topic}`,
          `Shared channel: ${channel} (Thread: ${threadId})`,
          `Post your positions/critiques with MCP \`agent_channel({ action: "post", channel: "${channel}", body: "<position>" })\`, read peers with \`agent_channel({ action: "read", channel: "${channel}" })\`, and wait for follow-up rounds. CLI fallback: \`dirijen agent channel post ${channel} "<position>"\` / \`dirijen agent channel read ${channel}\`.`,
        ].join('\n'),
        autoSettle: 'explicit_only',
      });
      peers.push(peer);
    }

    const peerIds = peers.map((p) => p.id);
    const peerIdSet = new Set(peerIds);
    const rounds = input.rounds ?? 2;

    for (let r = 1; r <= rounds; r += 1) {
      const cursorStart = await ports.journal.head();
      let cursor = cursorStart;
      const roster = peers.map((p) => `${p.name ?? p.id}:${p.address}`).join(', ');
      const targetTurns = new Map<ParticipantId, number>();

      for (const peer of peers) {
        const latest = (await ports.participants.get(peer.id)) ?? peer;
        if (latest.state === 'failed' || latest.state === 'cancelled') {
          throw new Error(`council round ${r} peer '${peer.id}' has ${latest.state}`);
        }
        targetTurns.set(peer.id, latest.turnCount + 1);
        await ports.participants.prompt(
          peer.id,
          `Round ${r}/${rounds}. Channel: ${channel}. Read prior peer posts via MCP \`agent_channel({ action: "read", channel: "${channel}" })\` then post your Round ${r} analysis with \`agent_channel({ action: "post", channel: "${channel}", body: "<response>" })\`. CLI fallback: \`dirijen agent channel read ${channel}\` / \`dirijen agent channel post ${channel} "<response>"\`. Peers: ${roster}. Thread: ${threadId}. Topic: ${input.topic}`,
          { onBusy: 'queue' },
        );
      }

      for (;;) {
        const current = (await ports.participants.list({ rootId })).filter((p) => peerIdSet.has(p.id));
        const deadPeer = current.find((p) => p.state === 'failed' || p.state === 'cancelled');
        if (deadPeer !== undefined) {
          throw new Error(`council round ${r} peer '${deadPeer.id}' ended ${deadPeer.state}`);
        }
        const roundComplete = current.every((p) => {
          const expected = targetTurns.get(p.id) ?? 1;
          return (p.state === 'waiting' && p.turnCount >= expected) || isTerminalParticipantState(p.state);
        });
        if (roundComplete) {
          if (ports.state !== undefined) {
            const channelMessages = await ports.mailbox.inbox({ to: channel, rootId });
            await ports.state.put(rootId, `council:round:${r}`, {
              round: r,
              messageCount: channelMessages.length,
              peers: current.map((p) => ({ id: p.id, name: p.name, turnCount: p.turnCount })),
            });
          }
          break;
        }
        const res = await waitForRecipeEvent(
          ports,
          deadline,
          `council round ${r} timed out`,
          {
            afterSeq: cursor,
            rootId,
            types: ['participant.turn.completed', 'participant.settled'],
            subjectIds: peerIds,
            mode: 'any',
          },
          input,
        );
        cursor = res.headSeq;
      }
    }

    if (input.settlePeersOnExit === true) {
      for (const peer of peers) {
        const current = await ports.participants.get(peer.id);
        if (current && !isTerminalParticipantState(current.state)) {
          await ports.participants.cancel(current.id, 'council_finished');
        }
      }
    }
    await closeRecipeRun(ports, ownedRunId, 'completed');

    const finalPeers = (await ports.participants.list({ rootId })).filter((p) => peerIdSet.has(p.id));
    return { rootId, threadId, channel, peers: finalPeers };
  } catch (error) {
    await cleanupRecipeFailure(ports, ownedRunId, peers, 'council_aborted', error);
    throw error;
  }
}
