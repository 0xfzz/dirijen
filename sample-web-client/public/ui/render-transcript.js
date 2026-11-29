/**
 * Render the transcript.
 *
 * The messages come from `GET /api/sessions/:id/messages` — core's *projection*
 * of the event log. This file never folds raw events into a thread: if the
 * projection were wrong, the UI would be wrong in the same way, which is exactly
 * how you notice a core bug instead of papering over it.
 */
import { clock, el, emit, textNodes } from './dom.js';
import { can, RUNNING, state } from './state.js';

const STATUS_WORD = { ok: 'done', failed: 'failed', cancelled: 'cancelled', running: 'running' };

function blockNode(block) {
  switch (block.type) {
    case 'text':
      return textNodes(block.text ?? '');

    case 'thinking':
      return el('div', { class: 'b-thinking', text: block.text ?? '' });

    case 'tool_call': {
      const payload = {
        ...(block.input !== undefined ? { input: block.input } : {}),
        ...(block.result !== undefined ? { result: block.result } : {}),
      };
      const details = el(
        'details',
        { class: 'tool' },
        el(
          'summary',
          { class: 'tool-head' },
          el('span', { class: 'name', text: block.name ?? 'tool' }),
          el('span', { text: block.id ?? '' }),
          el('span', { class: `st ${block.status}`, text: block.status }),
        ),
      );
      if (Object.keys(payload).length > 0) {
        details.append(el('div', { class: 'tool-body', text: JSON.stringify(payload, null, 2) }));
      }
      return details;
    }

    case 'attention': {
      const parts = [
        el(
          'div',
          { class: 'attn-head' },
          el('span', { class: 'attn-kind', text: block.kind }),
          el('span', { class: 'attn-title', text: block.title }),
          el('span', {
            class: 'attn-meta',
            text: block.outcome ? `→ ${block.outcome.type}` : 'awaiting answer',
          }),
        ),
      ];
      if (block.detail) parts.push(el('div', { class: 'attn-detail', text: block.detail }));
      return el('div', { class: 'plan' }, ...parts);
    }

    case 'plan': {
      const items = (block.steps ?? []).map((step) =>
        el('li', { class: step.status ?? '', text: step.title }),
      );
      return el(
        'div',
        { class: 'plan' },
        el('div', { class: 'plan-title', text: block.title ?? 'plan' }),
        el('ol', {}, ...items),
      );
    }

    case 'usage': {
      const bits = [];
      if (block.inputTokens != null) bits.push(`in ${block.inputTokens}`);
      if (block.outputTokens != null) bits.push(`out ${block.outputTokens}`);
      if (block.cachedInputTokens != null) bits.push(`cached ${block.cachedInputTokens}`);
      if (block.costUsd != null) bits.push(`$${block.costUsd}`);
      return el('div', { class: 'b-usage', text: `usage · ${bits.join(' · ') || '—'}` });
    }

    case 'error':
      return el('div', {
        class: 'b-error',
        text: `${block.message}${block.code ? ` (${block.code})` : ''}`,
      });

    // A file change a tool made, or the agent made directly. The diff text is data: shown, never parsed.
    case 'diff':
      return el(
        'details',
        { class: 'tool' },
        el(
          'summary',
          { class: 'tool-head' },
          el('span', { class: 'name', text: block.path ?? 'file' }),
          el('span', { text: block.change ?? 'edit' }),
        ),
        block.unified ? el('pre', { class: 'b-code', text: block.unified }) : null,
      );

    // A background task: its output as it arrives, and a stop when the harness allows one.
    case 'task': {
      const running = block.status === 'running';
      return el(
        'div',
        { class: 'plan' },
        el(
          'div',
          { class: 'attn-head' },
          el('span', { class: 'attn-kind', text: block.kind ?? 'task' }),
          el('span', { class: 'attn-title', text: block.title ?? block.taskId }),
          el('span', { class: `st ${block.status}`, text: STATUS_WORD[block.status] ?? block.status }),
          running && can('tasks')
            ? el('button', { type: 'button',
                class: 'ghost danger',
                text: 'Stop',
                onclick: () => emit('stop-task', block.taskId),
              })
            : null,
        ),
        block.output ? el('pre', { class: 'b-code', text: block.output }) : null,
      );
    }

    case 'subagent':
      return el('div', {
        class: 'b-usage',
        text: `subagent · ${block.title ?? block.agentId} · ${STATUS_WORD[block.status] ?? block.status}`,
      });

    case 'compaction': {
      const before = block.tokensBefore != null ? ` · ${block.tokensBefore} → ${block.tokensAfter ?? '?'} tokens` : '';
      return el('div', { class: 'b-usage', text: `compaction ${block.status}${before}` });
    }

    case 'notice':
      return el('div', {
        class: block.level === 'warning' ? 'b-error' : 'b-usage',
        text: block.message ?? '',
      });

    case 'retry':
      return el('div', {
        class: 'b-usage',
        text: `retry ${block.attempt}${block.willRetry ? ' (will retry)' : ''} · ${block.reason ?? ''}`,
      });

    default:
      // A block type this UI does not know yet: show the data, never drop it.
      return el('div', { class: 'b-usage', text: JSON.stringify(block) });
  }
}

export function renderTranscript() {
  const container = document.querySelector('#transcript');

  if (!state.session) {
    container.replaceChildren(
      el('div', { class: 'empty', text: 'Pick a session on the left, or start one.' }),
    );
    return;
  }

  if (state.messages.length === 0) {
    const working = state.session.state === 'working';
    container.replaceChildren(
      el('div', {
        class: 'empty',
        text: working ? 'working…' : 'no messages yet — send a prompt',
      }),
    );
    return;
  }

  const json = JSON.stringify(state.messages);
  if (json === state.lastJson) return;
  state.lastJson = json;

  const atBottom =
    container.scrollTop + container.clientHeight >= container.scrollHeight - 40;

  // A rollback drops this turn and every later one, so it is offered on a user turn, and never mid-turn.
  const rollbackOk = can('rollback') && !RUNNING.has(state.session.state);

  const nodes = state.messages.map((message) =>
    el(
      'div',
      { class: `msg ${message.role}` },
      el(
        'div',
        { class: 'msg-head' },
        el('span', { class: 'role', text: message.role }),
        el('span', { text: `#${message.seq}` }),
        el('span', { text: clock(message.at) }),
        message.model ? el('span', { text: message.model }) : null,
        rollbackOk && message.role === 'user' && message.turnId
          ? el('button', { type: 'button',
              class: 'ghost tiny-btn',
              text: 'roll back to here',
              title: 'drop this turn and every later one from the conversation (the log keeps them)',
              onclick: () => emit('rollback', message),
            })
          : null,
      ),
      el('div', { class: 'bubble' }, ...(message.blocks ?? []).map(blockNode)),
    ),
  );

  container.replaceChildren(...nodes);
  if (atBottom) container.scrollTop = container.scrollHeight;
}