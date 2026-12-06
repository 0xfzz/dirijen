/**
 * `@dirijen/adapter-opencode` — wraps OpenCode for the Dirijen Protocol.
 *
 * Two wrappers, for two ways to drive OpenCode:
 *   - `createOpencodeAdapter()` — `opencode acp` over ACP: runs and long-lived
 *     sessions, live model and mode changes, interrupt, and permission asks. Use this.
 *   - `opencodeSpec` — `opencode run`, one process per turn. Kept for one-shot runs.
 *     It is the default export, so `--adapter @dirijen/adapter-opencode` still loads it.
 */
import { opencodeSpec } from './opencode.ts';

export { createOpencodeAdapter, opencodeAcpSpec } from './opencode-acp.ts';
export { opencodeSpec };
export default opencodeSpec;
