import type { AttentionRequest } from '@dirijen/web-sdk';
import type { AttentionGates } from '../capabilities.ts';
import type { AnswerIntent } from '../encoding.ts';

export interface KindCardProps {
  request: AttentionRequest;
  gates: AttentionGates;
  answer: (intent: AnswerIntent) => void;
  busy: boolean;
}
