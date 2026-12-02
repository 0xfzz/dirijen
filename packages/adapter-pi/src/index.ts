/**
 * `@dirijen/adapter-pi` — wraps Pi (`pi --mode rpc`) for the Dirijen Protocol.
 */
import { createPiAdapter } from './pi.ts';

export { createPiAdapter, PI_RPC_ARGV, type PiAdapterOptions } from './pi.ts';
export {
  classifyFailure,
  createPiEventState,
  eventsFromPiRecord,
  type PiEventState,
  toolKindFor,
  uiNoticeEvents,
  uiRequestDraft,
  uiResponseFor,
} from './pi-events.ts';
export { foldPiTranscript, readPiHistory } from './pi-history.ts';
export { describePiSessionHead, encodePiSessionDir, listPiSessions, piSessionsRoot } from './pi-sessions.ts';

export default createPiAdapter();
