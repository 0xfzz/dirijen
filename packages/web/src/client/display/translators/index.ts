/**
 * The built-in translator set (all priority 0), in the order they are registered.
 * Order is not load-bearing — `orderTranslators` re-sorts by priority then id —
 * but keeping the real pipelines' translators together documents the default set.
 */
import type { DisplayTranslator } from '@dirijen/web-sdk/display';
import { attentionTranslator } from './attention.tsx';
import { transcriptBlockTranslator } from './blocks.tsx';
import { coordinationDisplayTranslators } from './coordination.tsx';
import { filePreviewTranslator } from './files.tsx';

export const builtinDisplayTranslators: readonly DisplayTranslator[] = [
  transcriptBlockTranslator,
  attentionTranslator,
  filePreviewTranslator,
  ...coordinationDisplayTranslators,
];
