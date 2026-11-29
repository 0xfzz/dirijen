/**
 * `@dirijen/adapter-codex` — wraps Codex for the Dirijen Protocol.
 *
 * Two wrappers, for two ways to drive Codex:
 *   - `createCodexAppServer()` — `codex app-server`, one long-lived thread per session:
 *     steer, interrupt, compaction, rollback and native import. Use this.
 *   - `codexSpec` — `codex exec`, one process per turn. Kept for one-shot runs; its
 *     event shapes are not fixture-verified.
 */
import { codexSpec } from './codex.ts';

export {
  APP_SERVER_ARGV,
  approvalDraft,
  createCodexAppServer,
  decisionFor,
  eventsFromNotification,
} from './app-server.ts';
export { codexSpec };
export default codexSpec;
