/**
 * `@dirijen/adapter-claude` — wraps Claude Code for the Dirijen Protocol.
 *
 * An exec spec: pass it to `createDirijen({ adapterSpecs: [claudeSpec] })`, or
 * load it from the CLI with `--adapter @dirijen/adapter-claude`.
 */
import { claudeSpec } from './claude.ts';

export { claudeControl, claudePromptFrame, claudeReply } from './claude-control.ts';
export { claudeSpec };
export default claudeSpec;
