/**
 * Editing the draft must not move the transcript. Replacing a selected draft
 * shrinks and regrows the composer within one frame; the browser clamps the
 * transcript's scroll position on the way, which once read as the reader
 * scrolling up, so later replies landed off screen. Needs a real layout.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession } from './helpers.ts';

const TRANSCRIPT = `document.querySelector('[data-slot="transcript"]')`;
const EDITOR = `document.querySelector('[data-ui="composer-input"]')`;
const DRAFT = 'alpha\nbravo\ncharlie\ndelta\necho';

test('editing the draft neither drops nor forces follow-to-bottom', { timeout: 90_000 }, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => booted.dispose());
  const { body } = await createTestSession(booted);
  const id = body.id as string;
  const browser = await BrowserPage.launch(binary, { width: 1100, height: 700 });
  t.after(() => browser.close());

  const evaluate = <T>(expression: string): Promise<T> => browser.evaluate<T>(expression);
  const frames = (): Promise<unknown> =>
    evaluate('new Promise((done) => requestAnimationFrame(() => setTimeout(done, 120)))');
  const fromBottom = (): Promise<number> =>
    evaluate(`Math.round(${TRANSCRIPT}.scrollHeight - ${TRANSCRIPT}.scrollTop - ${TRANSCRIPT}.clientHeight)`);
  const reply = async (marker: string): Promise<void> => {
    const sent = await booted.call(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: `${'filler line\n\n'.repeat(12)}${marker}` }),
    });
    assert.ok(sent.status < 300, `prompt accepted (${sent.status})`);
    await browser.waitFor(() => evaluate<boolean>(`${TRANSCRIPT}.textContent.includes('${marker}')`), {
      label: marker,
    });
    await frames();
  };
  /** Native insertion over the whole draft, as dictation and input methods do. */
  const replaceDraft = async (text: string): Promise<void> => {
    await evaluate(`(() => { ${EDITOR}.focus(); getSelection().selectAllChildren(${EDITOR}); })()`);
    await browser.send('Input.insertText', { text });
    await frames();
  };

  await browser.goto(`${booted.server.url}/session/${encodeURIComponent(id)}`);
  await browser.waitFor(() => evaluate<boolean>(`!!${EDITOR} && !!${TRANSCRIPT}`), { label: 'the chat' });
  await reply('first-marker');
  await reply('second-marker');
  await replaceDraft(DRAFT);
  await evaluate(`(() => { ${TRANSCRIPT}.scrollTop = ${TRANSCRIPT}.scrollHeight; })()`);
  await frames();
  assert.ok(
    await evaluate<boolean>(`${TRANSCRIPT}.scrollHeight > ${TRANSCRIPT}.clientHeight + 300`),
    'scrollable',
  );
  assert.ok((await fromBottom()) <= 2, 'starts at the bottom');

  await replaceDraft(`${DRAFT} again`);
  assert.ok((await fromBottom()) <= 2, 'replacing the draft keeps the bottom in view');
  await reply('third-marker');
  assert.ok((await fromBottom()) <= 2, 'the next reply is followed');

  // A reader who scrolled up stays there, whatever they type.
  const box = await evaluate<{ x: number; y: number }>(
    `(() => { const r = ${TRANSCRIPT}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...box, deltaX: 0, deltaY: -600 });
  await browser.waitFor(async () => (await fromBottom()) > 200, { label: 'scrolled up' });
  await frames();
  const held = await evaluate<number>(`${TRANSCRIPT}.scrollTop`);
  await replaceDraft(DRAFT);
  await replaceDraft('short');
  assert.equal(Math.round(await evaluate<number>(`${TRANSCRIPT}.scrollTop`)), Math.round(held));
  assert.deepEqual(browser.errors, []);
});
