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
} from './pi-events.ts';
export { foldPiTranscript, readPiHistory } from './pi-history.ts';
export { isPiProjectTrusted, listPiMcpServers } from './pi-mcp.ts';
export {
  describePiSessionHead,
  encodePiSessionDir,
  listPiSessions,
  piAgentDir,
  piSessionsRoot,
} from './pi-sessions.ts';
export { uiNoticeEvents, uiRequestDraft, uiResponseFor } from './pi-ui.ts';

export default createPiAdapter();
