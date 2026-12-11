#!/usr/bin/env node
/**
 * A scripted ACP agent for the session tests: JSON-RPC 2.0 over stdio, kept alive
 * across prompts, so a test can tell whether two turns shared one process.
 *
 * Each prompt is answered with `echo: <text> model=<m> mode=<mode> pid=<pid> n=<count>`,
 * so a turn shows what the process was switched to and which process ran it.
 * The prompt text picks the behaviour:
 *   - `slow`  holds the turn until `session/cancel`, then answers `cancelled`
 *   - `ask`   sends a real `session/request_permission` and echoes the answer
 *   - `fail`  answers the prompt with a JSON-RPC error
 *   - `die`   exits the process mid-turn
 *
 * Model `nope` and mode `nope` are refused, so a refusal can be tested.
 */
import { createInterface } from 'node:readline';

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const SESSION = 'fake-session-1';

let model = 'model-a';
let mode = 'ask';
let prompts = 0;
let inFlight = null; // the held `slow` prompt, the one `session/cancel` answers
let nextRequestId = 1000;
const awaitingAnswer = new Map();

const echo = (sessionId, text) =>
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });

const textOf = (prompt) =>
  (Array.isArray(prompt) ? prompt : [])
    .map((block) => (typeof block?.text === 'string' ? block.text : ''))
    .join('');

async function handlePrompt(id, params) {
  prompts += 1;
  const text = textOf(params.prompt);
  const { sessionId } = params;

  if (text.includes('die')) process.exit(3);
  if (text.includes('fail')) return send({ id, error: { code: -32000, message: 'boom' } });

  if (text.trim() === '/compact') {
    const update = (body) => send({ method: 'session/update', params: { sessionId, update: body } });
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress' });
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed' });
    update({ sessionUpdate: 'usage_update', used: 1_200, size: 10_000 });
    return send({ id, result: { stopReason: 'end_turn' } });
  }

  if (text.trim() === '/compact-summary') {
    const update = (body) => send({ method: 'session/update', params: { sessionId, update: body } });
    update({ sessionUpdate: 'usage_update', used: 422_883, size: 1_048_576 });
    return send({
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 418_845, outputTokens: 4_038 } },
    });
  }

  if (text.includes('ask')) {
    const requestId = nextRequestId++;
    const answered = new Promise((resolve) => awaitingAnswer.set(requestId, resolve));
    send({
      id: requestId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          toolCallId: `call-${requestId}`,
          title: 'ls -la',
          args: { CommandLine: 'ls -la' },
          status: 'pending',
        },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    });
    const reply = await answered;
    echo(sessionId, `answer=${reply?.outcome?.optionId ?? 'none'}`);
    return send({ id, result: { stopReason: 'end_turn' } });
  }

  echo(sessionId, `echo: ${text} model=${model} mode=${mode} pid=${process.pid} n=${prompts}`);
  if (text.includes('slow')) {
    inFlight = { id, sessionId };
    return; // answered by session/cancel
  }
  send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2 } } });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  // An answer to a request this agent made (the permission ask).
  if (msg.id !== undefined && msg.method === undefined) {
    const resolve = awaitingAnswer.get(msg.id);
    if (resolve) {
      awaitingAnswer.delete(msg.id);
      resolve(msg.result);
    }
    return;
  }

  switch (msg.method) {
    case 'initialize':
      return send({
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } },
      });
    case 'session/new':
      return send({ id: msg.id, result: { sessionId: SESSION } });
    case 'session/set_model':
      if (msg.params.modelId === 'nope') {
        return send({ id: msg.id, error: { code: -32602, message: 'Unknown model ID' } });
      }
      model = msg.params.modelId;
      return send({ id: msg.id, result: {} });
    case 'session/set_mode':
      if (msg.params.modeId === 'nope') {
        return send({ id: msg.id, error: { code: -32602, message: 'Unknown mode ID' } });
      }
      mode = msg.params.modeId;
      return send({ id: msg.id, result: {} });
    case 'session/cancel':
      if (inFlight) {
        const held = inFlight;
        inFlight = null;
        return send({ id: held.id, result: { stopReason: 'cancelled' } });
      }
      return;
    case 'session/prompt':
      return void handlePrompt(msg.id, msg.params);
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'not supported' } });
  }
});
