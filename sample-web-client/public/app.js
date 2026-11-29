/**
 * Entry point: bind the DOM to the action layer, then boot.
 *
 * Everything this file wires is a user gesture → one wire call (see ui/actions.js)
 * or a server push → a re-read. There is no derived state kept here on purpose.
 */
import { $, fail, setConn } from './ui/dom.js';
import { state } from './ui/state.js';
import {
  act,
  answerRequest,
  compactCurrent,
  continueLatest,
  createSession,
  fillComposer,
  forkCurrent,
  importNative,
  loadAdapters,
  loadInfo,
  loadNative,
  loadSessions,
  loginAdapter,
  onAdapterChange,
  policyAllow,
  policyExplain,
  probeAll,
  refreshCurrent,
  renameCurrent,
  rollbackTo,
  scheduleRefresh,
  selectSession,
  sendPrompt,
  setConfig,
  setMode,
  setModel,
  steerCurrent,
  stopTask,
  toggleArchive,
} from './ui/actions.js';
import { connectEvents } from './ui/inspector.js';

const ACTIONS = [
  ['act-interrupt', 'interrupt'],
  ['act-resume', 'resume'],
  ['act-seen', 'seen'],
  ['act-close', 'close'],
];

function policyFields() {
  const command = $('#p-command').value.trim();
  const agent = $('#p-agent').value.trim();
  const tool = $('#p-tool').value.trim();
  return {
    kind: 'permission',
    ...(command ? { command } : {}),
    ...(agent ? { agent } : {}),
    ...(tool ? { tool } : {}),
  };
}

function bind() {
  $('#new-session').addEventListener('submit', (event) => {
    event.preventDefault();
    const model = $('#model').value.trim();
    const permissionMode = $('#permission').value.trim();
    void createSession({
      adapterId: $('#adapter').value,
      cwd: $('#cwd').value.trim(),
      onNoAnswer: $('#onnoanswer').value,
      ...(model ? { model } : {}),
      ...(permissionMode ? { permissionMode } : {}),
    });
  });

  $('#adapter').addEventListener('change', () => void onAdapterChange());
  $('#probe-all').addEventListener('click', () => void probeAll());
  $('#refresh-sessions').addEventListener('click', () => void loadSessions());
  $('#show-archived').addEventListener('change', (event) => {
    state.showArchived = event.target.checked;
    void loadSessions();
  });

  $('#act-rename').addEventListener('click', () => void renameCurrent());
  $('#act-archive').addEventListener('click', () => void toggleArchive());
  $('#act-fork').addEventListener('click', () => void forkCurrent());
  $('#act-compact').addEventListener('click', () => void compactCurrent());
  $('#s-model').addEventListener('change', (event) => void setModel(event.target.value.trim()));
  $('#s-mode').addEventListener('change', (event) => void setMode(event.target.value));

  $('#native-load').addEventListener('click', () => void loadNative());
  $('#native-latest').addEventListener('click', () => void continueLatest());

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    const box = $('#prompt');
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    void sendPrompt(text);
  });

  // Enter sends, Shift+Enter breaks the line.
  $('#prompt').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      $('#composer').requestSubmit();
    }
  });

  $('#steer').addEventListener('click', () => {
    const box = $('#prompt');
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    void steerCurrent(text);
  });

  for (const [id, kind] of ACTIONS) {
    $(`#${id}`).addEventListener('click', () => void act(kind));
  }

  // Gestures raised by rendered content (a transcript block, a chip, a card, a config control).
  document.addEventListener('dj:rollback', (event) => void rollbackTo(event.detail));
  document.addEventListener('dj:stop-task', (event) => void stopTask(event.detail));
  document.addEventListener('dj:config', (event) => void setConfig(event.detail));
  document.addEventListener('dj:chip', (event) => fillComposer(event.detail));
  document.addEventListener('dj:import', (event) => void importNative(event.detail));
  document.addEventListener('dj:login', (event) => void loginAdapter(event.detail));

  $('#policy-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void policyExplain(policyFields());
  });
  $('#policy-allow').addEventListener('click', () => void policyAllow(policyFields()));

  $('#clear-events').addEventListener('click', () => $('#events').replaceChildren());

  document.addEventListener('dj:select', (event) => void selectSession(event.detail));
  document.addEventListener('dj:answer', (event) =>
    void answerRequest(event.detail.request, event.detail.outcome),
  );
}

/** Runtime events that change the sidebar (a new session, a state, an answer). */
const SIDEBAR_EVENTS = new Set([
  'session.created',
  'session.state',
  'session.seen',
  'session.closed',
  'session.deleted',
  'session.renamed',
  'session.archived',
  'session.model',
  'session.mode',
  'session.config',
  'session.commands',
  'attention.answered',
]);

async function boot() {
  bind();

  try {
    await loadInfo();
    await loadAdapters();
    await loadSessions();
  } catch (error) {
    fail(error);
    setConn('offline', 'bad');
    return;
  }

  connectEvents((item) => {
    if (item.sessionId && item.sessionId === state.currentId) scheduleRefresh();

    if (item.stream === 'runtime' && SIDEBAR_EVENTS.has(item.event.type)) {
      void loadSessions();
    }

    // A fresh ask must appear even if the transcript did not change.
    if (item.event.type === 'permission.request' && item.sessionId === state.currentId) {
      void refreshCurrent();
    }
  });

  // Reopen the most recent session (core persisted it; the server holds nothing).
  const first = state.sessions[0];
  if (first) await selectSession(first.id);
}

void boot();