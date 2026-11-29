/**
 * The inspector: what core actually EMITTED, next to what it PROJECTED.
 *
 * This panel is the reason the sample exists — it is the difference between "the
 * chat looks right" and "the event stream is right". Every item is one `StreamItem`
 * from the SSE connection, showing its `seq`, stream kind, type and payload.
 */
import { $, el, setConn } from './dom.js';
import { state } from './state.js';

function summarize(item) {
  const event = item.event ?? {};
  switch (event.type) {
    case 'text.delta':
    case 'thinking.delta':
      return JSON.stringify(event.text ?? '').slice(0, 70);
    case 'tool.call':
      return `${event.name ?? '?'} ${event.id ?? ''}`;
    case 'tool.result':
      return `${event.id ?? '?'} → ${event.status ?? '?'}`;
    case 'permission.request':
      return `${event.request?.kind ?? '?'}: ${event.request?.title ?? ''}`;
    case 'state':
      return event.state;
    case 'session.state':
      return `${event.state}${event.reason ? ` (${event.reason})` : ''}`;
    case 'session.created':
      return `${event.adapterId} in ${event.cwd}`;
    case 'prompt.submitted':
      return JSON.stringify(event.text ?? '').slice(0, 60);
    case 'turn.completed':
      return `stopReason: ${event.stopReason}`;
    case 'usage':
      return `in ${event.inputTokens ?? '?'} / out ${event.outputTokens ?? '?'}`;
    case 'error':
      return event.message;
    case 'session.model':
      return `model → ${event.model ?? 'default'}`;
    case 'attention.answered':
      return `${event.requestId} → ${event.outcome?.type ?? '?'}`;
    case 'attention.expired':
      return event.requestId;
    case 'stream.lagged':
      return `missed ${event.missed} (${event.fromSeq}..${event.toSeq})`;
    case 'raw':
      return `unmapped (${event.transport})`;
    default:
      return '';
  }
}

export function appendEvent(item) {
  if (!$('#only-current').checked) {
    // nothing to filter
  } else if (!item.sessionId || item.sessionId !== state.currentId) {
    return;
  }

  const container = $('#events');
  const type = item.event?.type ?? '?';
  const isRuntime = item.stream === 'runtime';
  const mine = item.sessionId === state.currentId;

  const node = el(
    'details',
    { class: `ev${mine ? ' mine' : ''}` },
    el(
      'summary',
      {},
      el(
        'div',
        { class: 'line' },
        el('span', { class: 'seq', text: String(item.seq) }),
        el('span', { class: `type${isRuntime ? ' runtime' : ''}`, text: type }),
        el('span', { class: 'sum', text: summarize(item) }),
      ),
    ),
    el('pre', { text: JSON.stringify(item, null, 2) }),
  );

  container.append(node);
  // Keep the panel bounded: a long turn emits hundreds of deltas.
  while (container.childElementCount > 300) container.firstElementChild?.remove();
  container.scrollTop = container.scrollHeight;
}

/** One EventSource for the whole app; the transcript is filtered client-side. */
export function connectEvents(onItem) {
  const es = new EventSource('/api/events?backfill=0');
  state.es = es;

  es.onopen = () => setConn('live', 'ok');

  es.onmessage = (message) => {
    let item;
    try {
      item = JSON.parse(message.data);
    } catch {
      return;
    }
    appendEvent(item);
    onItem(item);
  };

  es.onerror = () => {
    // EventSource reconnects on its own and replays from Last-Event-ID, so this
    // is a state to show, not a failure to handle.
    setConn('reconnecting', 'bad');
  };

  return es;
}