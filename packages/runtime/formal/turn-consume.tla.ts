/**
 * DIRECT — exercises the extracted turn-consumer lifetime tracker
 * `packages/runtime/src/sessions/session/turn-consume-state.ts`, used by the
 * Effect driver in `turn-consume.ts`.
 *
 * State: scenario preset and last result. Each scenario drives the production
 * helper through open/close events and finish paths and checks emitted close
 * events, notice text, reason caching, and open-lifetime cleanup.
 * Bounds: 9 event/finish scenarios.
 * Properties: normal stops preserve open lifetimes; abnormal cancellation/
 * error/unknown closes tools first, then tasks/subagents, emits a single notice
 * with exact counts, clears the sets; settled lifetimes emit nothing; repeated
 * finish returns the cached reason without duplicate events.
 * Exclusions: Effect iterator acquisition/release, adapter I/O, bus/reducer
 * side effects, interruption cause handling in `turn-consume.ts`.
 * @covers packages/runtime/src/sessions/session/turn-consume-state.ts packages/runtime/src/sessions/session/turn-consume.ts
 */
import type { AgentEvent } from '@dirijen/protocol';
import { createTurnConsumeState } from '../src/sessions/session/turn-consume-state.ts';

type Scenario =
  | 'normal_idle'
  | 'normal_open_tool'
  | 'error_tool'
  | 'cancel_all'
  | 'settled_no_close'
  | 'error_partial'
  | 'finish_cached'
  | 'unknown_empty'
  | 'cancelled_tool_stop';

let scenario: Scenario = 'normal_idle';
let consumeResult: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseConsumeScenario = (next: Scenario) => {
  scenario = next;
  consumeResult = 'idle';
};

const toolCall = (id: string): AgentEvent => ({ type: 'tool.call', id, name: 'bash' });
const toolProgress = (id: string): AgentEvent => ({ type: 'tool.progress', id, output: 'x' });
const toolResult = (id: string): AgentEvent => ({ type: 'tool.result', id, status: 'ok' });
const taskStarted = (id: string): AgentEvent => ({ type: 'task.started', taskId: id });
const taskFinished = (id: string): AgentEvent => ({ type: 'task.finished', taskId: id, status: 'ok' });
const agentStarted = (id: string): AgentEvent => ({ type: 'subagent.started', agentId: id });
const agentFinished = (id: string): AgentEvent => ({ type: 'subagent.finished', agentId: id, status: 'ok' });

export const runTurnConsumeScenario = () => {
  const state = createTurnConsumeState();
  let ok = true;
  if (scenario === 'normal_idle') {
    const out = state.finish({ signalAborted: false, stopReason: 'end_turn' });
    ok = out.reason === 'end_turn' && out.events.length === 0 && !state.hasOpenLifetimes();
  } else if (scenario === 'normal_open_tool') {
    state.observe(toolCall('t1'));
    const out = state.finish({ signalAborted: false, stopReason: 'end_turn' });
    ok = out.reason === 'end_turn' && out.events.length === 0 && state.hasOpenLifetimes();
  } else if (scenario === 'error_tool') {
    state.observe(toolCall('t1'));
    state.observe(toolProgress('t1'));
    const out = state.finish({ signalAborted: false, stopReason: 'error' });
    ok =
      out.reason === 'error' &&
      out.events.length === 2 &&
      out.events[0]?.type === 'tool.result' &&
      out.events[0]?.id === 't1' &&
      out.events[0]?.status === 'declined' &&
      out.events[1]?.type === 'notice' &&
      out.events[1]?.message.includes('1 tool call was still running') &&
      out.events[1]?.message.includes('marked cancelled in the transcript') &&
      !state.hasOpenLifetimes();
  } else if (scenario === 'cancel_all') {
    state.observe(toolCall('t1'));
    state.observe(taskStarted('k1'));
    state.observe(agentStarted('a1'));
    const out = state.finish({ signalAborted: true, stopReason: 'end_turn' });
    ok =
      out.reason === 'cancelled' &&
      out.events.length === 4 &&
      out.events[0]?.type === 'tool.result' &&
      out.events[1]?.type === 'task.finished' &&
      out.events[1]?.taskId === 'k1' &&
      out.events[2]?.type === 'subagent.finished' &&
      out.events[2]?.agentId === 'a1' &&
      out.events[3]?.type === 'notice' &&
      out.events[3]?.message.includes('1 tool call was still running') &&
      out.events[3]?.message.includes('1 background task was still running') &&
      out.events[3]?.message.includes('1 subagent was still running') &&
      !state.hasOpenLifetimes();
  } else if (scenario === 'settled_no_close') {
    state.observe(toolCall('t1'));
    state.observe(toolResult('t1'));
    state.observe(taskStarted('k1'));
    state.observe(taskFinished('k1'));
    state.observe(agentStarted('a1'));
    state.observe(agentFinished('a1'));
    const out = state.finish({ signalAborted: false, stopReason: 'unknown' });
    ok = out.reason === 'unknown' && out.events.length === 0 && !state.hasOpenLifetimes();
  } else if (scenario === 'error_partial') {
    state.observe(toolCall('t1'));
    state.observe(toolCall('t2'));
    state.observe(taskStarted('k1'));
    const out = state.finish({ signalAborted: false, stopReason: 'error' });
    ok =
      out.events.length === 4 &&
      out.events[0]?.type === 'tool.result' &&
      out.events[0]?.id === 't1' &&
      out.events[1]?.type === 'tool.result' &&
      out.events[1]?.id === 't2' &&
      out.events[2]?.type === 'task.finished' &&
      out.events[2]?.taskId === 'k1' &&
      out.events[3]?.type === 'notice' &&
      out.events[3]?.message.includes('2 tool calls were still running') &&
      out.events[3]?.message.includes('1 background task was still running');
  } else if (scenario === 'cancelled_tool_stop') {
    state.observe(toolCall('t1'));
    const out = state.finish({ signalAborted: false, stopReason: 'cancelled' });
    ok =
      out.reason === 'cancelled' &&
      out.events.length === 2 &&
      out.events[0]?.type === 'tool.result' &&
      out.events[0]?.id === 't1' &&
      out.events[0]?.status === 'declined' &&
      out.events[1]?.type === 'notice' &&
      out.events[1]?.message.includes('1 tool call was still running') &&
      out.events[1]?.message.includes('marked cancelled in the transcript') &&
      !state.hasOpenLifetimes();
  } else if (scenario === 'finish_cached') {
    state.observe(toolCall('t1'));
    const first = state.finish({ signalAborted: true, stopReason: 'end_turn' });
    const second = state.finish({ signalAborted: false, stopReason: 'end_turn' });
    ok =
      first.reason === 'cancelled' &&
      first.events.length === 2 &&
      second.reason === 'cancelled' &&
      second.events.length === 0 &&
      !state.hasOpenLifetimes();
  } else {
    const out = state.finish({ signalAborted: false, stopReason: 'unknown' });
    ok = out.reason === 'unknown' && out.events.length === 0 && !state.hasOpenLifetimes();
  }
  consumeResult = ok ? 'ok' : 'fail';
};

export const turnConsumeContractHolds = () => consumeResult !== 'fail';
