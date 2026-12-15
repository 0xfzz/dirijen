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
 *   - `subagent` answers the prompt at once, then keeps working in a CHILD
 *     session on `fake/child_update` (the shape that used to make a turn look
 *     finished mid-run), closing the child ~250 ms later
 *   - `bgtask` backgrounds a shell in its tool result, answers the prompt at
 *     once, then resumes with a completion chunk ~250 ms later unsolicited
 *   - `bgjob` backgrounds a shell: the tool call completes "running", the
 *     prompt answers at once, and the completion chunk arrives ~250 ms later
 *     (the shape that used to end a turn while the command still ran)
 *   - `subagent-long` like `subagent`, but the child never finishes in test time
 *   - `bgtwo` backgrounds two shells; a marker-less wake chunk, a continuation
 *     chunk after a gap, then the second shell's structured completion
 *   - `retry` reports a vendor retry notice on `session_info_update`
 *   - `form`  asks for a filled form (`elicitation/create`) and echoes the answer
 *
 * Model `nope` and mode `nope` are refused, so a refusal can be tested.
 */
import { createInterface } from 'node:readline';

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const SESSION = 'fake-session-1';
/** The child-session channel this agent uses; a spec declares the same method. */
const CHILD_METHOD = 'fake/child_update';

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

/** One frame on the child-session channel, shaped like a harness that runs subagents. */
const childFrame = (sessionId, childSessionId, body) =>
  send({
    method: CHILD_METHOD,
    params: {
      rootSessionId: sessionId,
      childSessionId,
      parentSessionId: sessionId,
      depth: 1,
      ...body,
    },
  });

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

  if (text.includes('form')) {
    const requestId = nextRequestId++;
    const answered = new Promise((resolve) => awaitingAnswer.set(requestId, resolve));
    send({
      id: requestId,
      method: 'elicitation/create',
      params: {
        mode: 'form',
        sessionId,
        toolCallId: `call-${requestId}`,
        message: 'Questions',
        requestedSchema: {
          type: 'object',
          properties: {
            colour: {
              type: 'string',
              title: 'Colour',
              description: 'Which colour do you prefer?',
              enum: ['red', 'green'],
            },
          },
          required: ['colour'],
        },
      },
    });
    const reply = await answered;
    echo(sessionId, `form=${reply?.action ?? 'none'} colour=${reply?.content?.colour ?? '-'}`);
    return send({ id, result: { stopReason: 'end_turn' } });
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

  if (text.includes('subagent-long')) {
    // Like `subagent`, but the child does not finish on any test timescale:
    // the turn is held until the caller aborts it (or the process dies).
    send({ id, result: { stopReason: 'end_turn' } });
    childFrame(sessionId, 'child-long', { type: 'status', status: 'created', title: 'long child work' });
    childFrame(sessionId, 'child-long', {
      type: 'update',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'child-long: still working' },
      },
    });
    setTimeout(
      () => childFrame(sessionId, 'child-long', { type: 'status', status: 'completed' }),
      60_000,
    ).unref();
    return;
  }

  if (text.includes('bgtwo')) {
    // Two backgrounded shells. The prompt answers at once; the first wake
    // chunk carries NO structured finish (plain text), a continuation chunk
    // follows after a generation gap, and only then does the second shell's
    // structured completion arrive — the shape that used to let the
    // continuation chunk spuriously finish the second shell early.
    const update = (body) => send({ method: 'session/update', params: { sessionId, update: body } });
    for (const [shellID, callId] of [
      ['sh-1', 'call-b2-1'],
      ['sh-2', 'call-b2-2'],
    ]) {
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: callId,
        name: 'run_command',
        title: `sleep ${shellID}`,
        kind: 'execute',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID, pid: 4242 } },
        content: [
          {
            type: 'content',
            content: { type: 'text', text: `Command moved to the background (shell ID: ${shellID}).` },
          },
        ],
      });
    }
    send({ id, result: { stopReason: 'end_turn' } });
    setTimeout(() => echo(sessionId, 'Wake one: the first shell is done'), 250);
    setTimeout(() => echo(sessionId, 'continuing after the wake'), 700);
    setTimeout(() => echo(sessionId, 'Background command completed: `two`'), 1_100);
    return;
  }

  if (text.includes('subagent')) {
    // The parent answers FIRST, then the child keeps working: the exact shape
    // that used to end a turn while the work was still going.
    send({ id, result: { stopReason: 'end_turn' } });
    childFrame(sessionId, 'child-1', { type: 'status', status: 'created', title: 'child work' });
    childFrame(sessionId, 'child-1', {
      type: 'update',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'child: still working' },
      },
    });
    setTimeout(() => childFrame(sessionId, 'child-1', { type: 'status', status: 'completed' }), 250);
    return;
  }

  if (text.includes('bgjob')) {
    // A shell moved to the background: the tool call completes carrying a
    // running shell id, the prompt answers at once, and the completion
    // arrives later as an unsolicited chunk — the exact shape that used to
    // end the turn while the command was still running.
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-bg1',
          name: 'run_command',
          title: 'sleep 30 && echo done',
          kind: 'execute',
          status: 'completed',
          rawOutput: { metadata: { status: 'running', shellID: 'sh-bg1', pid: 4242 } },
          content: [
            {
              type: 'content',
              content: {
                type: 'text',
                text: 'Command moved to the background (shell ID: sh-bg1).\nPID: 4242',
              },
            },
          ],
        },
      },
    });
    send({ id, result: { stopReason: 'end_turn' } });
    setTimeout(() => echo(sessionId, 'Background command completed: `done`'), 250);
    return;
  }

  if (text.includes('background-shell')) {
    // The shell times out into the background: the tool call completes
    // "running", the prompt answers at once, and the completion chunk
    // arrives later, unsolicited — after the reply, like the real harness.
    const update = (body) => send({ method: 'session/update', params: { sessionId, update: body } });
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-bg1',
      status: 'completed',
      kind: 'execute',
      title: 'sleep 10 && echo DONE',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_bg1', pid: 4242 } },
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'Command moved to the background (shell ID: sh_bg1).' },
        },
      ],
    });
    send({ id, result: { stopReason: 'end_turn' } });
    setTimeout(
      () =>
        update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Background command completed: `DONE`' },
        }),
      250,
    );
    return;
  }

  if (text.includes('retry')) {
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          _meta: { 'fake/retry': { attempt: 2, error: { message: 'rate limited' } } },
        },
      },
    });
    return send({ id, result: { stopReason: 'end_turn' } });
  }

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
