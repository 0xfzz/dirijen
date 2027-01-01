/**
 * The chats and profiles named in a prompt. A named chat is handed a task later
 * by this chat's agent; any other target is a mention the agent acts on now.
 */
import { CoordError, type CoordService } from '@dirijen/coordination';
import type { Session } from '@dirijen/protocol';
import type { MessageCoordinationTarget } from '@dirijen/web-sdk';
import type { NamedChat } from '../../coordination/delegation-handover.ts';
import { HttpError } from '../../http.ts';
import { toHttpError } from '../coordination.ts';
import {
  compileCoordinationMentions,
  type ParsedCoordinationTarget,
  replaceMentionTokensWithLabels,
  toMessageTarget,
} from '../coordination-mentions.ts';

export interface CompiledTargetMentions {
  readonly text: string;
  readonly syntheticText: boolean;
  /** Every named target, for the message as it is shown. */
  readonly targets: readonly MessageCoordinationTarget[];
  /** Prompt context for the mentions that are not hand-overs. */
  readonly block: string | undefined;
  readonly named: readonly NamedChat[];
}

export async function compileTargetMentions(input: {
  readonly coordination: CoordService | undefined;
  readonly session: Session;
  readonly targets: readonly ParsedCoordinationTarget[];
  readonly text: string;
  readonly mode: 'prompt' | 'steer';
}): Promise<CompiledTargetMentions> {
  const { coordination, session, targets, mode } = input;
  let { text } = input;
  if (targets.length === 0) {
    return { text, syntheticText: false, targets: [], block: undefined, named: [] };
  }
  if (coordination === undefined) {
    throw new HttpError(503, 'INVALID_STATE', 'coordination service is unavailable');
  }
  const handOvers = targets.filter((target) => target.handOver === true);
  const mentions = targets.filter((target) => target.handOver !== true);
  let syntheticText = false;
  let block: string | undefined;
  if (mentions.length > 0) {
    try {
      const compiled = await compileCoordinationMentions({
        service: coordination,
        originSession: session,
        targets: mentions,
        proseText: text,
      });
      text = compiled.text;
      syntheticText = compiled.syntheticText;
      block = compiled.mentionBlock;
    } catch (error) {
      if (mode === 'steer' && error instanceof CoordError && error.code === 'INVALID_STATE') {
        throw new HttpError(
          409,
          'INVALID_STATE',
          'Cannot steer delegation mentions into a busy session before an active coordination run exists; queue the message instead so the next turn launches with coordination env.',
        );
      }
      toHttpError(error);
    }
  }
  if (handOvers.length > 0) text = replaceMentionTokensWithLabels(text, handOvers);
  return {
    text,
    syntheticText,
    targets: targets.map(toMessageTarget),
    block,
    named: handOvers.flatMap((target) =>
      target.sessionId === undefined
        ? []
        : [{ sessionId: target.sessionId, includeContext: target.includeContext === true }],
    ),
  };
}
