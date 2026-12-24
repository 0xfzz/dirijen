/**
 * The interactive channel for `claude -p`, over the stream-json control protocol.
 *
 * VERIFIED 2026-11-28 against `claude 2.1.332` (test/fixtures/claude-control-question.ndjson).
 *
 * `claude -p` is fully non-interactive, and its tool profile has the interactive
 * tools REMOVED — so a headless claude cannot ask at all, and the model that tries
 * (`AskUserQuestion`, and `ToolSearch`-ing for `ask_user`) collects a refusal.
 * One flag changes that: `--permission-prompt-tool stdio` makes the CLI present
 * itself as a permission consumer, which re-adds `AskUserQuestion`,
 * `EnterPlanMode` and `ExitPlanMode` to `system/init`'s `tools[]` AND routes their
 * asks to us as `can_use_tool` frames:
 *
 *   {"type":"control_request","request_id":"<id>",
 *    "request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion",
 *               "input":{"questions":[{"question":"..","header":"..",
 *                         "options":[{"label":"..","description":".."}],
 *                                       "multiSelect":false}]},
 *               "requires_user_interaction":true}}
 *
 * We answer on the SAME pipe, and the answer is what releases the tool:
 *
 *   {"type":"control_response","response":{"subtype":"success","request_id":"<id>",
 *    "response":{"behavior":"allow",
 *                "updatedInput":{"questions":[...],"answers":{"<question>":"<label>"}}}}}
 *
 * Three facts that had to be MEASURED, not assumed:
 *
 *   1. The prompt must arrive as a `user` frame on stdin (`--input-format
 *      stream-json`). With the prompt as an argv positional the CLI never reads
 *      stdin as a control pipe, and the ask dies as
 *      `Tool permission request failed: AbortError: Stream closed`.
 *   2. An ask BLOCKS the turn, and the answer resumes the SAME turn — unlike
 *      `agy`, whose question ends the turn. So `behaviour: 'blocking'`.
 *   3. The CLI does NOT exit after `result` while stdin is open; closing stdin
 *      when the turn ends is what lets it exit cleanly (probe: exit 0).
 *
 * `answers` is keyed by the QUESTION TEXT (not an index or an id), so a question's
 * prompt is its stable key on the way back.
 */

import type { ControlSpec } from '@dirijen/exec';
import { claudeAck, claudeAsk, claudeReply } from './claude-control-pure.ts';

export { claudePromptFrame, claudeReply, claudeResponse } from './claude-control-pure.ts';

/** The spec-declared vocabulary. The transport holds none of these field names. */
export const claudeControl: ControlSpec = {
  ask: claudeAsk,
  reply: claudeReply,
  // The CLI acks our own requests on this pipe. Bookkeeping, not conversation.
  ack: claudeAck,
};
