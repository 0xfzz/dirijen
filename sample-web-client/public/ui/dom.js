/** DOM helpers. Untrusted text always goes through `textContent`, never innerHTML. */

export const $ = (selector) => document.querySelector(selector);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Code fences become <pre>; everything else is escaped text. No HTML is ever parsed. */
export function textNodes(text) {
  const frag = document.createDocumentFragment();
  const fence = /```[a-zA-Z0-9]*\n?([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = fence.exec(text)) !== null) {
    if (match.index > last) {
      frag.append(el('div', { class: 'b-text', text: text.slice(last, match.index) }));
    }
    frag.append(el('pre', { class: 'b-code', text: (match[1] ?? '').replace(/\n$/, '') }));
    last = fence.lastIndex;
  }
  if (last < text.length) frag.append(el('div', { class: 'b-text', text: text.slice(last) }));
  return frag;
}

const PALETTE = {
  info: ['#1b2431', '#2b3a4b', '#d7e0ea'],
  ok: ['#0f1f14', '#1d3d28', '#3fb950'],
  error: ['#1f1111', '#4a1f1f', '#ffb4ae'],
};

/** One fixed column for every toast, so several stack instead of overprinting each other. */
function toastColumn() {
  let column = document.querySelector('#toasts');
  if (!column) {
    column = el('div', { id: 'toasts' });
    Object.assign(column.style, {
      position: 'fixed',
      bottom: '18px',
      left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: '8px',
      zIndex: '50',
      pointerEvents: 'none',
    });
    document.body.append(column);
  }
  return column;
}

export function toast(message, kind = 'info') {
  const [bg, border, fg] = PALETTE[kind] ?? PALETTE.info;
  const node = el('div', { text: message });
  Object.assign(node.style, {
    maxWidth: '70ch',
    padding: '9px 14px',
    borderRadius: '8px',
    font: '13px/1.4 system-ui, sans-serif',
    background: bg,
    border: `1px solid ${border}`,
    color: fg,
    whiteSpace: 'pre-wrap',
    boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
  });
  toastColumn().append(node);
  setTimeout(() => node.remove(), kind === 'error' ? 7000 : 3200);
}

/** A core error carries `code` and `hint`; show all three, they are the diagnosis. */
export function fail(error) {
  const parts = [error?.message ?? String(error)];
  if (error?.code) parts.push(`(${error.code})`);
  if (error?.hint) parts.push(`\n${error.hint}`);
  toast(parts.join(' '), 'error');
}

export function setConn(text, kind = '') {
  const node = $('#conn');
  node.textContent = text;
  node.className = `pill ${kind}`.trim();
}

export const shortId = (id) => (typeof id === 'string' ? id.replace(/^ses_/, '#') : '—');

export const clock = (at) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Cross-module actions without import cycles: the DOM is the bus. */
export const emit = (name, detail) =>
  document.dispatchEvent(new CustomEvent(`dj:${name}`, { detail }));