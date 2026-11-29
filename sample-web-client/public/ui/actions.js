/**
 * Actions: every user gesture becomes ONE core call, through the wire.
 *
 * No optimistic state lives here. After a call we re-read from the server, so
 * what you see is always core's answer — if core and the UI ever disagreed, the
 * UI would show core's version and you would see the bug.
 */
import { $, el, fail, shortId, toast } from './dom.js';
import { RUNNING, state } from './state.js';
import {
  renderAdapterCard,
  renderAttention,
  renderChips,
  renderNative,
  renderComposer,
  renderSession,
  renderSessions,
} from './render.js';
import { renderTranscript } from './render-transcript.js';

export async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
  });

  if (res.status === 204) return null;

  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: { message: text } };
  }

  if (!res.ok) {
    const error = new Error(body?.error?.message ?? res.statusText);
    error.code = body?.error?.code;
    error.hint = body?.error?.hint;
    error.status = res.status;
    throw error;
  }
  return body;
}

// ── boot data ──────────────────────────────────────────────────────────────

export async function loadInfo() {
  state.info = await api('/api/info');
  const cwd = $('#cwd');
  if (cwd && !cwd.value) cwd.value = state.info.cwd ?? '';
  $('#conn').title = `contract ${state.info.contractVersion}`;
  document.title = `dirijen · ${state.info.adapters.length} harnesses`;
}

export async function loadAdapters() {
  state.adapters = await api('/api/adapters');
  const select = $('#adapter');
  select.replaceChildren();

  for (const adapter of state.adapters) {
    const probe = state.probes.get(adapter.id);
    const mark = !probe ? '' : probe.installed ? ' ✓' : ' ✗';
    const asks = adapter.attention?.structured ? ' · asks' : '';
    select.append(el('option', { value: adapter.id }, `${adapter.id}${mark}${asks}`));
  }

  // Prefer a harness we actually ship and can ask questions with.
  const preferred = ['agy', 'claude', 'opencode', 'codex'].find((id) =>
    state.adapters.some((adapter) => adapter.id === id),
  );
  if (preferred) select.value = preferred;

  await onAdapterChange();
}

/**
 * Fill the permission-mode suggestions from what the adapter really offers.
 *
 * The modes are the adapter's, reported by core as `AdapterInfo.permissions.modes`.
 * An adapter that offers none reports `[]`, and the field stays free text rather than
 * inventing a vocabulary: a mode we guessed could be a promise that fails at launch.
 */
function renderPermissionModes(modes) {
  const list = $('#permission-options');
  list.replaceChildren();
  for (const mode of modes) list.append(el('option', { value: mode.id }, mode.name ?? ''));
  $('#permission').placeholder =
    modes.length > 0 ? 'harness default' : 'none offered — free text';
  // Say where the options came from: the adapter, via core. A mode we invented could
  // be a promise that fails at launch, so an empty list says so out loud.
  $('#permission-hint').textContent =
    modes.length > 0
      ? `${modes.length} from the adapter — ${modes.map((mode) => mode.id).join(', ')}`
      : 'this adapter reports no modes — free text';
}

export async function onAdapterChange() {
  const id = $('#adapter').value;
  if (!id) return;

  const summary = state.adapters.find((adapter) => adapter.id === id);
  if (summary) renderAdapterCard(summary, state.probes.get(id));

  // `adapters.get` is the only adapter call that spawns — probe on demand.
  let info = null;
  try {
    info = await api(`/api/adapters/${encodeURIComponent(id)}`);
    state.probes.set(id, info.probe);
    renderAdapterCard(info, info.probe);
  } catch (error) {
    fail(error);
  }

  renderPermissionModes(info?.permissions?.modes ?? []);

  const list = $('#model-options');
  list.replaceChildren();
  try {
    const models = await api(`/api/adapters/${encodeURIComponent(id)}/models`);
    // Kept for the session bar's model picker too, so both offer the same list.
    state.models.set(id, models);
    for (const model of models.slice(0, 500)) {
      list.append(el('option', { value: model.id }, model.name ?? ''));
    }
    $('#new-hint').textContent =
      models.length > 0
        ? `${models.length} models listed by the harness`
        : 'the harness lists no models — type one, or leave it as the default';
  } catch {
    $('#new-hint').textContent = 'could not list models (that is allowed)';
  }
}

export async function probeAll() {
  for (const adapter of state.adapters) {
    try {
      const info = await api(`/api/adapters/${encodeURIComponent(adapter.id)}`);
      state.probes.set(adapter.id, info.probe);
    } catch {
      /* one missing binary must not hide the others */
    }
  }
  await loadAdapters();
  toast(
    state.adapters
      .map((a) => `${a.id}: ${state.probes.get(a.id)?.installed ? 'installed' : 'missing'}`)
      .join(' · '),
  );
}

// ── sessions ───────────────────────────────────────────────────────────────

export async function createSession(fields) {
  try {
    const session = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(fields),
    });
    $('#new-hint').textContent = `created ${session.id}`;
    await loadSessions();
    await selectSession(session.id);
  } catch (error) {
    fail(error);
  }
}

export async function loadSessions() {
  try {
    state.sessions = await api(state.showArchived ? '/api/sessions' : '/api/sessions?archived=0');
    renderSessions();
  } catch (error) {
    fail(error);
  }
}

export async function selectSession(id) {
  state.currentId = id;
  state.session = null;
  state.messages = [];
  state.attention = [];
  state.lastJson = '';
  renderSessions();
  await refreshCurrent();
}

/** Re-read the current session, its transcript and its pending attention. */
export async function refreshCurrent() {
  const id = state.currentId;
  if (!id) return;

  try {
    const [session, messages, attention] = await Promise.all([
      api(`/api/sessions/${encodeURIComponent(id)}`),
      api(`/api/sessions/${encodeURIComponent(id)}/messages`),
      api(`/api/attention?sessionId=${encodeURIComponent(id)}`).catch(() => []),
    ]);

    // A faster click may have superseded this response.
    if (state.currentId !== id) return;

    state.session = session;
    state.attention = attention;
    state.messages = messages;

    renderSession();
    renderComposer();
    renderChips();
    renderAttention();
    renderTranscript();
    renderSessions();
  } catch (error) {
    fail(error);
  }
}

export function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => void refreshCurrent(), 90);
}

// ── turn control ───────────────────────────────────────────────────────────

export async function sendPrompt(text) {
  const id = state.currentId;
  if (!id) return;

  // While a turn runs, a prompt queues behind it (core runs it when the turn ends). Idle, it is
  // an ordinary turn. The wire answers `queued` at once, so this never waits for the turn.
  const busy = RUNNING.has(state.session?.state);

  try {
    // 202: accepted. The turn's progress arrives on the event stream, not here.
    const accepted = await api(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: 'POST',
      body: JSON.stringify(busy ? { text, onBusy: 'queue' } : { text }),
    });
    if (accepted?.queued) toast('queued — it runs when the current turn ends', 'ok');
    else if (accepted?.state) toast(`turn started (${accepted.state})`, 'ok');
    scheduleRefresh();
  } catch (error) {
    fail(error);
  }
}

/** Steer: put text INTO the running turn now. Needs a harness that keeps a process. */
export async function steerCurrent(text) {
  const id = state.currentId;
  if (!id || !text) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/steer`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    toast('steered into the running turn', 'ok');
    scheduleRefresh();
  } catch (error) {
    fail(error);
  }
}

// ── session management: the interface-B gestures beyond a prompt ───────────

/** Run one change to the session, then re-read the session and the list. */
async function changeSession(change) {
  try {
    const result = await change();
    await refreshCurrent();
    await loadSessions();
    return result;
  } catch (error) {
    fail(error);
    return undefined;
  }
}

const sessionPath = (suffix = '') => `/api/sessions/${encodeURIComponent(state.currentId)}${suffix}`;

export async function renameCurrent() {
  const session = state.session;
  if (!session) return;
  const title = window.prompt('Name this session', session.title ?? '');
  if (title === null || title.trim() === '') return;
  await changeSession(() =>
    api(sessionPath('/rename'), { method: 'POST', body: JSON.stringify({ title: title.trim() }) }),
  );
}

export async function toggleArchive() {
  const session = state.session;
  if (!session) return;
  const archived = !session.archived;
  await changeSession(() =>
    api(sessionPath('/archive'), { method: 'POST', body: JSON.stringify({ archived }) }),
  );
  toast(archived ? 'archived — hidden from the live list' : 'restored', 'ok');
}

export async function forkCurrent() {
  if (!state.session) return;
  try {
    const forked = await api(sessionPath('/fork'), { method: 'POST', body: '{}' });
    toast(`forked into ${shortId(forked.id)} — a new session, the original is unchanged`, 'ok');
    await loadSessions();
    await selectSession(forked.id);
  } catch (error) {
    fail(error);
  }
}

export async function compactCurrent() {
  if (!state.session) return;
  await changeSession(async () => {
    await api(sessionPath('/compact'), { method: 'POST' });
    toast('compaction started — its progress is in the transcript and the activity panel', 'ok');
  });
}

/** Roll back to just BEFORE a user turn. The turn and every later one leave the transcript. */
export async function rollbackTo(message) {
  if (!state.session || !message.turnId) return;
  const text = (message.blocks ?? []).find((block) => block.type === 'text')?.text ?? '';
  const preview = text.length > 60 ? `${text.slice(0, 60)}…` : text;
  const ok = window.confirm(
    `Roll back to just before "${preview}"?\n\nThat turn and every later one leave the conversation. The event log keeps them.`,
  );
  if (!ok) return;
  await changeSession(() =>
    api(sessionPath('/rollback'), { method: 'POST', body: JSON.stringify({ turnId: message.turnId }) }),
  );
}

/** The model for FUTURE turns; an empty value is the harness default. */
export async function setModel(model) {
  if (!state.session) return;
  await changeSession(() =>
    api(sessionPath('/model'), { method: 'POST', body: JSON.stringify({ model: model || null }) }),
  );
}

export async function setMode(mode) {
  if (!state.session) return;
  await changeSession(() =>
    api(sessionPath('/mode'), {
      method: 'POST',
      body: JSON.stringify({ permissionMode: mode || null }),
    }),
  );
}

export async function setConfig({ optionId, value }) {
  if (!state.session) return;
  await changeSession(() =>
    api(sessionPath('/config'), { method: 'POST', body: JSON.stringify({ optionId, value }) }),
  );
}

export async function stopTask(taskId) {
  if (!state.session) return;
  await changeSession(() => api(sessionPath(`/tasks/${encodeURIComponent(taskId)}/stop`), { method: 'POST' }));
}

/** A slash command or a suggestion: put it in the composer, for the user to send. */
export function fillComposer(text) {
  const box = $('#prompt');
  box.value = text;
  box.focus();
}

// ── the harness's own sessions, and its login ──────────────────────────────

export async function loadNative() {
  const id = $('#adapter').value;
  const summary = state.adapters.find((adapter) => adapter.id === id);
  if (!summary?.session?.importable) {
    state.native = [];
    $('#native-list').replaceChildren(
      el('div', { class: 'hint', text: 'this harness cannot list its sessions' }),
    );
    return;
  }
  try {
    const cwd = $('#cwd').value.trim();
    state.native = await api(
      `/api/adapters/${encodeURIComponent(id)}/native${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`,
    );
    renderNative();
  } catch (error) {
    fail(error);
  }
}

export async function importNative(native) {
  const adapterId = $('#adapter').value;
  const cwd = native.cwd || $('#cwd').value.trim();
  try {
    const session = await api('/api/sessions/import', {
      method: 'POST',
      body: JSON.stringify({
        adapterId,
        nativeId: native.nativeId,
        cwd,
        ...(native.title ? { title: native.title } : {}),
        onNoAnswer: $('#onnoanswer').value,
      }),
    });
    toast(`imported ${shortId(session.id)} — the next prompt resumes it`, 'ok');
    await loadSessions();
    await selectSession(session.id);
  } catch (error) {
    fail(error);
  }
}

/** `--continue`: the most recently used session of this harness, without its id. */
export async function continueLatest() {
  const adapterId = $('#adapter').value;
  try {
    const session = await api('/api/sessions/resume-latest', {
      method: 'POST',
      body: JSON.stringify({ adapterId }),
    });
    await loadSessions();
    await selectSession(session.id);
  } catch (error) {
    fail(error);
  }
}

export async function loginAdapter(id) {
  try {
    toast(`logging in to ${id} — this waits for the harness's own login to finish`);
    const result = await api(`/api/adapters/${encodeURIComponent(id)}/login`, { method: 'POST' });
    toast(result.ok ? 'logged in — probing again' : `not logged in: ${result.detail}`, result.ok ? 'ok' : 'error');
    await onAdapterChange();
  } catch (error) {
    fail(error);
  }
}

export async function act(kind) {
  const id = state.currentId;
  if (!id) return;

  try {
    if (kind === 'close') {
      // DELETE removes the session's record. Its event log stays, so the history is not lost.
      if (!window.confirm('Close this session? It is removed from the list; its event log is kept.')) return;
      await api(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.currentId = null;
      state.session = null;
      state.messages = [];
      state.attention = [];
      state.lastJson = '';
      renderSession();
      renderComposer();
      renderAttention();
      renderTranscript();
      await loadSessions();
      return;
    }

    const res = await api(`/api/sessions/${encodeURIComponent(id)}/${kind}`, { method: 'POST' });
    if (kind === 'seen' && res) toast('marked seen');
    await refreshCurrent();
  } catch (error) {
    fail(error);
  }
}

export async function answerRequest(request, outcome) {
  try {
    const result = await api(`/api/attention/${encodeURIComponent(request.id)}/answer`, {
      method: 'POST',
      body: JSON.stringify({
        sessionId: request.sessionId,
        generation: request.generation,
        ...outcome,
      }),
    });
    // `acceptance` is a VALUE from core, not a success/failure exception.
    toast(`answer → ${result.acceptance}`, result.acceptance === 'accepted' ? 'ok' : 'error');
    await refreshCurrent();
  } catch (error) {
    fail(error);
  }
}

// ── policy ─────────────────────────────────────────────────────────────────

function showDecision(decision) {
  const box = $('#policy-result');
  box.className = 'card';
  box.replaceChildren(
    el('div', {}, el('b', { text: 'action ' }), decision.action),
    el('div', { class: 'hint', text: decision.reason ?? '' }),
    el('div', {
      class: 'hint',
      text: decision.rule
        ? `rule: ${decision.rule.source}${decision.rule.index != null ? ` #${decision.rule.index}` : ''}`
        : 'rule: none matched',
    }),
  );
}

export async function policyExplain(fields) {
  try {
    showDecision(await api('/api/policy/explain', { method: 'POST', body: JSON.stringify(fields) }));
  } catch (error) {
    fail(error);
  }
}

export async function policyAllow(fields) {
  try {
    await api('/api/policy', {
      method: 'POST',
      body: JSON.stringify([{ match: fields, action: 'allow_once' }]),
    });
    toast('policy rule added (allow_once)', 'ok');
    await policyExplain(fields);
  } catch (error) {
    fail(error);
  }
}