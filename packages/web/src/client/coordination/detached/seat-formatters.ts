/**
 * Journal formatters for the coordinator seat events (`coordinator.detached`,
 * `coordinator.adopted`), kept beside the detached-run UI they explain.
 */

import { textField } from '../lifecycle/recipe-event-labels.ts';
import type { CoordinationEventFormatterCore } from '../registry-core.ts';

export const COORDINATOR_SEAT_FORMATTERS = [
  {
    id: 'coordinator.detached',
    category: 'lifecycle',
    match: (type) => type === 'coordinator.detached',
    title: () => 'Coordinator chat lost',
    summary: (ctx) => textField(ctx.data, 'reason'),
    tone: 'warning',
  },
  {
    id: 'coordinator.adopted',
    category: 'lifecycle',
    match: (type) => type === 'coordinator.adopted',
    title: () => 'Run adopted into a chat',
    summary: (ctx) => textField(ctx.data, 'actor'),
    tone: 'success',
  },
] as const satisfies readonly CoordinationEventFormatterCore[];
