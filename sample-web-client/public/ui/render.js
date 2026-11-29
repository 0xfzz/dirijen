/** Presentational renderers: sidebar, session bar, composer, attention cards. */
import { el, emit, shortId } from './dom.js';
import { adapterOfSession, can, PROMPTABLE, RUNNING, state } from './state.js';

// ── sessions list ──────────────────────────────────────────────────────────

export function renderSessions() {
  const list = document.querySelector('#sessions');
  list.replaceChildren();

  if (state.sessions.length === 0) {
    list.append(el('li', { class: 'hint', text: 'no sessions yet' }));
    return;
  }

  for (const session of state.sessions) {
    const pending = session.pendingAttention?.length ?? 0;
    const active = session.id === state.currentId;

    list.append(
      el(
        'li',
        {
          class: `session${active ? ' active' : ''}${session.archived ? ' archived' : ''}`,
          onclick: () => emit('select', session.id),
        },
        el('span', { class: `state ${session.state}`, text: session.state }),
        el(
          'div',
          {},
          el('div', {
            class: 's-title',
            text: session.title || `${session.adapterId} · ${session.cwd}`,
          }),
          el(
            'div',
            { class: 's-sub' },
            el('span', { text: shortId(session.id) }),
            el('span', { text: session.adapterId }),
            pending > 0 ? el('span', { text: `${pending} pending` }) : null,
            session.archived ? el('span', { text: 'archived' }) : null,
            session.seen ? el('span', { text: 'seen' }) : null,
          ),
        ),
      ),
    );
  }
}

/** The import panel: the harness's own sessions for the chosen adapter and directory. */
export function renderNative() {
  const list = document.querySelector('#native-list');
  list.replaceChildren();

  if (state.native.length === 0) {
    list.append(el('div', { class: 'hint', text: 'none listed — press List, or the harness has none here' }));
    return;
  }

  for (const native of state.native) {
    const when = native.updatedAt ? new Date(native.updatedAt).toLocaleString() : null;
    list.append(
      el(
        'div',
        { class: 'native' },
        el('div', { class: 's-title', text: native.title || native.nativeId }),
        el('div', {
          class: 's-sub',
          text: [native.cwd, when].filter(Boolean).join(' · ') || native.nativeId,
        }),
        el('button', { type: 'button',
          class: 'ghost',
          text: 'Import',
          title: 'adopt this session here, so the next prompt resumes it',
          onclick: () => emit('import', native),
        }),
      ),
    );
  }
}

// ── session bar ────────────────────────────────────────────────────────────

const ACTIONS = ['act-interrupt', 'act-resume', 'act-seen', 'act-close', 'act-rename', 'act-archive'];

const $ = (selector) => document.querySelector(selector);

/** A control for one configuration option the harness advertised. */
function configControl(option) {
  const onChange = (value) => emit('config', { optionId: option.id, value });

  if (option.type === 'boolean') {
    return el(
      'label',
      { class: 'cfg', title: option.name },
      el('input', {
        type: 'checkbox',
        checked: option.current === true,
        onchange: (event) => onChange(event.target.checked),
      }),
      option.name,
    );
  }

  if (option.type === 'select') {
    const select = el(
      'select',
      { title: option.name, onchange: (event) => onChange(event.target.value) },
      ...(option.choices ?? []).map((choice) =>
        el('option', { value: choice.value, text: choice.name, title: choice.detail ?? '' }),
      ),
    );
    select.value = String(option.current);
    return el('label', { class: 'cfg' }, option.name, select);
  }

  // `text`: free text, committed on change.
  return el(
    'label',
    { class: 'cfg' },
    option.name,
    el('input', {
      value: String(option.current ?? ''),
      onchange: (event) => onChange(event.target.value),
    }),
  );
}

/** The model and mode pickers, and the harness's own configuration. */
function renderControls(session) {
  const adapter = adapterOfSession(session);
  const row = $('#s-controls');
  const selectable = adapter?.models?.selectable === true;
  const showMode = can('modes');
  const config = session.configOptions ?? [];
  const showConfig = can('config') && config.length > 0;

  row.hidden = !selectable && !showMode && !showConfig;

  const model = $('#s-model');
  model.closest('label').hidden = !selectable;
  model.value = session.model ?? '';
  const options = state.models.get(session.adapterId) ?? [];
  $('#s-model-options').replaceChildren(
    ...options.slice(0, 500).map((item) => el('option', { value: item.id }, item.name ?? '')),
  );

  const mode = $('#s-mode');
  mode.closest('label').hidden = !showMode;
  if (showMode) {
    // The session learns its modes from the harness's first turn; the adapter offers them from the start.
    const modes = session.availableModes?.length ? session.availableModes : (adapter?.permissions?.modes ?? []);
    mode.replaceChildren(
      el('option', { value: '', text: 'harness default' }),
      ...modes.map((item) => el('option', { value: item.id, text: item.name ?? item.id })),
    );
    mode.value = session.permissionMode ?? session.modeCurrent ?? '';
  }

  $('#s-config').replaceChildren(...(showConfig ? config.map(configControl) : []));
}

export function renderSession() {
  const session = state.session;

  if (!session) {
    $('#s-title').textContent = 'No session';
    $('#s-meta').replaceChildren();
    $('#s-controls').hidden = true;
    for (const id of ACTIONS) $(`#${id}`).disabled = true;
    $('#act-fork').hidden = true;
    $('#act-compact').hidden = true;
    return;
  }

  $('#s-title').textContent = session.title || `${session.adapterId} · ${session.cwd}`;

  // `replaceChildren` stringifies non-Nodes, so a `null` branch would literally
  // render "null". Build the list and drop the absent fields first.
  const meta = [
    el('span', {}, el('b', { text: 'state ' }), session.state),
    el('span', {}, el('b', { text: 'id ' }), session.id),
    el('span', {}, el('b', { text: 'adapter ' }), session.adapterId),
    session.model ? el('span', {}, el('b', { text: 'model ' }), session.model) : null,
    session.activeModel ? el('span', {}, el('b', { text: 'active ' }), session.activeModel) : null,
    session.nativeId ? el('span', {}, el('b', { text: 'native ' }), session.nativeId) : null,
    session.forkFrom ? el('span', {}, el('b', { text: 'forked from ' }), session.forkFrom) : null,
    el('span', {}, el('b', { text: 'gen ' }), String(session.generation)),
    el('span', {}, el('b', { text: 'seq ' }), String(session.lastSeq)),
    session.error
      ? el('span', { style: 'color:var(--bad)' }, el('b', { text: 'error ' }), session.error)
      : null,
  ].filter(Boolean);

  $('#s-meta').replaceChildren(...meta);

  $('#act-interrupt').disabled = session.state !== 'working';
  $('#act-resume').disabled = !session.nativeId;
  $('#act-seen').disabled = session.state !== 'done';
  $('#act-close').disabled = false;
  $('#act-rename').disabled = false;
  $('#act-archive').disabled = false;
  $('#act-archive').textContent = session.archived ? 'Unarchive' : 'Archive';

  // Shown only when the harness declares the capability; a hidden button is not a promise.
  $('#act-fork').hidden = !can('fork');
  $('#act-fork').disabled = !session.nativeId;
  $('#act-compact').hidden = !can('compact');
  $('#act-compact').disabled = !session.nativeId;

  renderControls(session);
}

export function renderComposer() {
  const session = state.session;
  const open = Boolean(session) && (PROMPTABLE.has(session.state) || RUNNING.has(session.state));
  const running = open && RUNNING.has(session.state);
  // A steer lands in the turn that is running, so it needs a harness that keeps a process.
  const canSteer = running && adapterOfSession()?.session?.longLived === true;

  $('#prompt').disabled = !open;
  $('#send').disabled = !open;
  $('#send').textContent = running ? 'Queue' : 'Send';
  $('#steer').hidden = !canSteer;
  $('#steer').disabled = !canSteer;

  $('#prompt').placeholder = running
    ? 'The agent is busy. Queue sends this after the current turn · Steer puts it into the turn now'
    : open
      ? 'Ask the agent…  (Enter to send · Shift+Enter for a new line)'
      : session
        ? `session is ${session.state} — interrupt it first`
        : 'start a session to prompt';
}

/** Slash commands and the harness's suggested follow-ups, as chips above the composer. */
export function renderChips() {
  const box = $('#chips');
  const session = state.session;
  box.replaceChildren(
    ...(session?.commands ?? []).map((command) =>
      el('button', { type: 'button',
        class: 'chip',
        text: `/${command.name}`,
        title: command.description ?? '',
        onclick: () => emit('chip', `/${command.name} `),
      }),
    ),
    ...(session?.suggestions ?? []).map((text) =>
      el('button', { type: 'button',
        class: 'chip suggest',
        text,
        title: 'suggested by the harness',
        onclick: () => emit('chip', text),
      }),
    ),
  );
  box.hidden = box.childElementCount === 0;
}

// ── attention ──────────────────────────────────────────────────────────────

const REQUEST_CANCELLED = { type: 'cancelled' };

function attentionCard(request) {
  const actions = el('div', { class: 'attn-actions' });

  // permission / plan / limit / form: a flat option list.
  for (const option of request.options ?? []) {
    const tone =
      option.kind?.startsWith('reject') || option.severity === 'dangerous' ? 'reject' : 'allow';
    actions.append(
      el('button', { type: 'button',
        class: tone,
        text: option.label ?? option.id,
        title: option.detail ?? option.kind ?? '',
        onclick: () => emit('answer', { request, outcome: { type: 'selected', optionId: option.id } }),
      }),
    );
  }

  // question: one choice per question. `selected` is what the adapter round-trips.
  for (const question of request.questions ?? []) {
    if (question.prompt) actions.append(el('div', { class: 'attn-detail', text: question.prompt }));
    for (const option of question.options ?? []) {
      actions.append(
        el('button', { type: 'button',
          class: 'allow',
          text: option.label ?? option.id,
          title: option.detail ?? '',
          onclick: () =>
            emit('answer', { request, outcome: { type: 'selected', optionId: option.id } }),
        }),
      );
    }
  }

  actions.append(
    el('button', { type: 'button',
      class: 'reject',
      text: 'Cancel',
      // `cancelled` is NOT `rejected`: some harnesses persist a rejection project-wide.
      title: 'cancelled leaves no saved decision; rejected may be remembered',
      onclick: () => emit('answer', { request, outcome: REQUEST_CANCELLED }),
    }),
  );

  const parts = [
    el(
      'div',
      { class: 'attn-head' },
      el('span', { class: 'attn-kind', text: request.kind }),
      el('span', { class: 'attn-title', text: request.title }),
      el('span', {
        class: 'attn-meta',
        text: `${request.behaviour ?? 'blocking'} · gen ${request.generation}`,
      }),
    ),
  ];
  if (request.detail) parts.push(el('div', { class: 'attn-detail', text: request.detail }));
  if (request.meta?.command) {
    parts.push(el('div', { class: 'attn-meta', text: `command: ${request.meta.command}` }));
  }
  if (request.canDefer) parts.push(el('div', { class: 'attn-meta', text: 'may be deferred' }));
  parts.push(actions);

  return el('div', { class: 'attn' }, ...parts);
}

export function renderAttention() {
  const slot = document.querySelector('#attention-slot');
  slot.replaceChildren();
  for (const request of state.attention) slot.append(attentionCard(request));
}

// ── adapter card (the new-session form) ────────────────────────────────────

export function renderAdapterCard(info, probe) {
  const card = document.querySelector('#adapter-card');
  card.replaceChildren();
  card.className = 'card';

  const rows = [
    el(
      'div',
      { class: 'row' },
      el('strong', { text: info.name ?? info.id }),
      el('span', { class: 'pill', text: info.tier }),
      el('span', { class: 'pill', text: info.source }),
    ),
  ];

  const status = !probe
    ? el('span', { class: 'pill', text: 'not probed' })
    : probe.installed
      ? el('span', { class: 'pill ok', text: `installed · v${probe.version ?? '?'}` })
      : el('span', { class: 'pill bad', text: 'not installed' });
  rows.push(el('div', { class: 'row' }, status));

  if (probe && !probe.installed) {
    rows.push(
      el('div', { class: 'hint', text: probe.reason ?? 'the binary was not found on PATH' }),
    );
  }
  if (probe?.installed) {
    rows.push(
      el('div', {
        class: 'hint',
        text: `${probe.binary ?? '?'} · auth ${probe.auth?.state ?? 'unknown'}`,
      }),
    );
  }

  const attention = info.attention ?? {};
  rows.push(
    el('div', {
      class: 'hint',
      text: attention.structured
        ? `can ask (${(attention.kinds ?? []).join(', ') || 'unknown'}) — approval cards appear above the composer`
        : 'cannot ask (structured:false) — authorise via the Policy panel; unanswered requests resolve by onNoAnswer',
    }),
  );

  const caps = Object.entries(info.capabilities ?? {})
    .filter(([, on]) => on === true)
    .map(([name]) => name);
  if (caps.length > 0) {
    rows.push(el('div', { class: 'hint', text: `capabilities: ${caps.join(', ')}` }));
  }

  const session = info.session ?? {};
  rows.push(
    el('div', {
      class: 'hint',
      text: `${session.longLived ? 'long-lived: one process kept across turns (steer, queue, live switches)' : 'one process per turn'}${session.importable ? ' · its sessions can be imported' : ''}`,
    }),
  );

  if (info.auth) {
    rows.push(
      el('div', {
        class: 'hint',
        text:
          `auth: ${(info.auth.allowed ?? []).join(' / ') || '—'}` +
          ` · orchestrator OAuth: ${info.auth.orchestratorConsumerOAuth}`,
      }),
    );
  }

  const models = info.models ?? {};
  rows.push(
    el('div', {
      class: 'hint',
      text: `models: ${models.selectable ? 'selectable' : 'fixed'} · ${models.listable ? 'listable' : 'no list command'}`,
    }),
  );

  // Only a harness that declares a login flow gets the button. It waits for that flow to finish.
  if (info.capabilities?.login === true) {
    rows.push(
      el(
        'div',
        { class: 'row' },
        // Inside the New session form, so `type` must be explicit: a bare button would submit it.
        el('button', {
          type: 'button',
          class: 'ghost',
          text: 'Log in',
          title: "runs the harness's own login flow; this waits until it finishes",
          onclick: () => emit('login', info.id),
        }),
      ),
    );
  }

  card.append(...rows);
}
