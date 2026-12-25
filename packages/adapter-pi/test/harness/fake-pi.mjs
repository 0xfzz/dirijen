#!/usr/bin/env node
/**
 * Fake `pi --mode rpc` binary for deterministic adapter tests.
 */
import { StringDecoder } from 'node:string_decoder';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('1.7.0\n');
  process.exit(0);
}

const flagValue = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
};

const resumeId = flagValue('--session');
const forkId = flagValue('--fork');
const sessionId = forkId ? `${forkId}-fork` : (resumeId ?? 'pi-fake-session-1');
let currentModel = {
  id: 'gpt-6.1-sol',
  name: 'GPT-6.1 Sol',
  provider: 'openai-codex',
  contextWindow: 500_000,
};
let thinkingLevel = 'medium';
const history = [];
let activeTimer = null;
let toolTimer = null;
let abortTimer = null;
let abortPending = false;
let pendingUiResolve = null;
let exitingAfterState = false;

const write = (obj) => {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
};

const respond = (id, command, success, dataOrError) => {
  if (success) {
    write({
      ...(id ? { id } : {}),
      type: 'response',
      command,
      success: true,
      ...(dataOrError !== undefined ? { data: dataOrError } : {}),
    });
  } else {
    write({ ...(id ? { id } : {}), type: 'response', command, success: false, error: String(dataOrError) });
  }
};

const models = [
  {
    id: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    provider: 'openai-codex',
    contextWindow: 500_000,
    reasoning: true,
  },
  {
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    contextWindow: 200_000,
    reasoning: true,
  },
  // A model with no reasoning support: Pi reports it both in the catalogue
  // row and in its thinking-level list (`['off']` only).
  { id: 'no-think-1', name: 'NoThink 1', provider: 'fake', contextWindow: 128_000, reasoning: false },
];

/** Pi's per-model thinking levels: reasoning models offer a range, others only `off`. */
const levelsFor = (model) => (model.reasoning === false ? ['off'] : ['off', 'low', 'medium', 'high']);

if (flagValue('--model')) {
  const m = flagValue('--model');
  const found = models.find((entry) => `${entry.provider}/${entry.id}` === m || entry.id === m);
  if (found) currentModel = found;
}

const decoder = new StringDecoder('utf8');
let buf = '';

function runPrompt(cmd, alreadyResponded) {
  const { id, type } = cmd;
  const msg = String(cmd.message ?? '');
  if (msg.startsWith('/handled')) {
    if (!alreadyResponded) respond(id, type, true, { disposition: 'handled' });
    return;
  }
  if (!alreadyResponded) respond(id, type, true, { disposition: 'started' });
  history.push(msg);

  if (msg.includes('[confirm]')) {
    write({ type: 'agent_start' });
    write({
      type: 'extension_ui_request',
      id: 'confirm-1',
      method: 'confirm',
      title: 'Run step?',
      message: 'Allow simulated step',
    });
    pendingUiResolve = (uiResp) => {
      const text = uiResp.confirmed ? 'confirmed!' : 'denied!';
      write({
        type: 'message_update',
        usage: {},
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
      });
      write({
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'stop',
          usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
        },
      });
      write({ type: 'agent_settled', aborted: false });
    };
    return;
  }

  if (msg.includes('[slow]')) {
    write({ type: 'agent_start' });
    write({
      type: 'message_update',
      usage: {},
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'working...' },
    });
    activeTimer = setTimeout(() => {
      activeTimer = null;
      write({ type: 'agent_settled', aborted: false });
    }, 5000);
    return;
  }

  if (msg.includes('[sleep]')) {
    write({ type: 'agent_start' });
    write({
      type: 'message_update',
      usage: {},
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'thinking' },
    });
    write({
      type: 'tool_execution_start',
      toolCallId: 'tc-sleep',
      toolName: 'bash',
      args: { command: 'sleep 240 && echo done' },
    });
    toolTimer = setTimeout(() => {
      toolTimer = null;
      write({
        type: 'tool_execution_end',
        toolCallId: 'tc-sleep',
        toolName: 'bash',
        result: { content: [{ type: 'text', text: 'done' }] },
        isError: false,
      });
      write({ type: 'agent_settled', aborted: false });
    }, 60_000);
    return;
  }

  write({ type: 'agent_start' });
  write({
    type: 'extension_ui_request',
    id: 'status-1',
    method: 'setStatus',
    statusKey: 'mcp',
    statusText: 'ok',
  });
  write({
    type: 'tool_execution_start',
    toolCallId: 'tc-1',
    toolName: 'read',
    args: { path: 'README.md' },
  });
  write({
    type: 'tool_execution_end',
    toolCallId: 'tc-1',
    toolName: 'read',
    result: { content: [{ type: 'text', text: 'readme content' }] },
    isError: false,
  });
  const imageCount = Array.isArray(cmd.images) ? cmd.images.length : 0;
  const reply = `echo:${msg}|model:${currentModel.provider}/${currentModel.id}|think:${thinkingLevel}|imgs:${imageCount}|turns:${history.length}|u2028:\u2028:end`;
  write({
    type: 'message_update',
    usage: {},
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: reply },
  });
  write({
    type: 'message_end',
    message: {
      role: 'assistant',
      stopReason: 'stop',
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, cost: { total: 0.001 } },
    },
  });
  write({ type: 'agent_settled', aborted: false });
}

function handleCommand(cmd) {
  const { id, type } = cmd;
  switch (type) {
    case 'get_state':
      respond(id, type, true, {
        model: currentModel,
        thinkingLevel,
        isStreaming: activeTimer !== null,
        isCompacting: false,
        steeringMode: 'one-at-a-time',
        followUpMode: 'one-at-a-time',
        sessionId,
        autoCompactionEnabled: true,
        messageCount: history.length,
        pendingMessageCount: 0,
      });
      if (process.env.PI_FAKE_EXIT_AFTER_STATE === '1') {
        exitingAfterState = true;
        process.stdout.write('', () => process.exit(7));
      }
      break;

    case 'get_available_models':
      respond(id, type, true, { models });
      break;

    case 'get_available_thinking_levels':
      respond(id, type, true, { levels: levelsFor(currentModel) });
      break;

    case 'get_commands':
      respond(id, type, true, {
        commands: [{ name: 'review', description: 'Review changes', source: 'prompt' }],
      });
      break;

    case 'set_model': {
      const found = models.find((m) => m.provider === cmd.provider && m.id === cmd.modelId);
      if (!found) {
        respond(id, type, false, `Model not found: ${cmd.provider}/${cmd.modelId}`);
        break;
      }
      currentModel = found;
      const answer =
        process.env.PI_FAKE_SPARSE_MODEL === '1'
          ? { id: found.id, name: found.name, provider: found.provider }
          : found;
      respond(id, type, true, answer);
      // Switching to a non-reasoning model drops Pi's own level to `off`,
      // announced like any other level change.
      if (found.reasoning === false && thinkingLevel !== 'off') {
        thinkingLevel = 'off';
        write({ type: 'thinking_level_changed', level: thinkingLevel });
      }
      break;
    }

    case 'set_thinking_level':
      thinkingLevel = cmd.level;
      respond(id, type, true);
      write({ type: 'thinking_level_changed', level: thinkingLevel });
      break;

    case 'compact': {
      const result = {
        summary: cmd.customInstructions ? `Compacted: ${cmd.customInstructions}` : 'Compacted summary',
        firstKeptEntryId: 'e1',
        tokensBefore: 10_000,
        estimatedTokensAfter: 2_500,
      };
      write({ type: 'compaction_start', reason: 'manual' });
      write({ type: 'compaction_end', reason: 'manual', result, aborted: false, willRetry: false });
      respond(id, type, true, result);
      break;
    }

    case 'bash':
      write({ type: 'bash_execution_update', id, delta: `running:${cmd.command}\n` });
      respond(id, type, true, {
        output: `ran:${cmd.command}\n`,
        exitCode: 0,
        cancelled: false,
        truncated: false,
      });
      break;

    case 'steer':
      history.push(`steer:${cmd.message}`);
      respond(id, type, true, { disposition: 'queued' });
      break;

    case 'abort': {
      const active = activeTimer !== null || toolTimer !== null;
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      if (toolTimer) {
        clearTimeout(toolTimer);
        toolTimer = null;
      }
      if (active) {
        respond(id, type, true);
        const finishAbort = () => {
          abortPending = false;
          if (process.env.PI_FAKE_ZERO_USAGE_ON_ABORT === '1') {
            write({
              type: 'message_end',
              message: {
                role: 'assistant',
                stopReason: 'aborted',
                usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
              },
            });
          }
          write({ type: 'agent_settled', aborted: true });
        };
        const delay = Number(process.env.PI_FAKE_ABORT_DELAY_MS ?? '0');
        if (delay > 0) {
          abortPending = true;
          abortTimer = setTimeout(() => {
            abortTimer = null;
            finishAbort();
          }, delay);
        } else {
          finishAbort();
        }
      } else {
        respond(id, type, true);
      }
      break;
    }

    case 'extension_ui_response':
      if (pendingUiResolve) {
        const resolve = pendingUiResolve;
        pendingUiResolve = null;
        resolve(cmd);
      }
      break;

    case 'prompt':
      // Match Pi's RPC guard: a plain prompt while a run is still active (or
      // aborting) is rejected unless streamingBehavior is supplied.
      if (
        !String(cmd.message ?? '').startsWith('/handled') &&
        (abortPending || activeTimer !== null || toolTimer !== null || pendingUiResolve !== null)
      ) {
        respond(
          id,
          type,
          false,
          "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
        );
        break;
      }
      runPrompt(cmd, false);
      break;

    default:
      respond(id, type, false, `unknown command: ${type}`);
  }
}

process.stdin.on('data', (chunk) => {
  if (exitingAfterState) return;
  buf += decoder.write(chunk);
  let nl = buf.indexOf('\n');
  while (nl !== -1) {
    const line = buf.slice(0, nl).replace(/\r$/, '');
    buf = buf.slice(nl + 1);
    if (line.trim()) {
      try {
        handleCommand(JSON.parse(line));
      } catch {
        write({ type: 'response', command: 'parse', success: false, error: 'bad json' });
      }
    }
    nl = buf.indexOf('\n');
  }
});

process.stdin.on('end', () => {
  if (activeTimer) clearTimeout(activeTimer);
  if (toolTimer) clearTimeout(toolTimer);
  if (abortTimer) clearTimeout(abortTimer);
  process.exit(0);
});
