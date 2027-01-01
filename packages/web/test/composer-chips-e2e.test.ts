/**
 * Mention chips in a real browser: they hold their content, and editing around
 * them neither dissolves a mention nor damages the rest of the draft.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { boot, createTestSession } from './helpers.ts';

const reference = (token: string, kind: string, name: string, extra: object = {}) => ({
  id: token,
  kind,
  name,
  detail: name,
  token: `@${token}`,
  path: name,
  serialized: name,
  ...extra,
});

const AGENT = reference('spawn:long', 'agent-profile', 'a-very-long-agent-profile-name-that-cannot-fit', {
  profileId: 'p1',
});
const SELECTION = reference('sel', 'selection', 'another-rather-long-file-name.ts', {
  range: { start: 10, end: 250 },
  context: 'a very long context label that goes on and on',
});

const EDITOR = `document.querySelector('[data-ui="composer-input"]')`;
const BACKSPACE = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
const CTRL = 2;

test('mention chips stay whole and survive editing', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({});
  const browser = await BrowserPage.launch(binary);
  try {
    const { body } = await createTestSession(booted);
    const url = `${booted.server.url}/session/${encodeURIComponent(body.id as string)}`;
    await browser.goto(url);

    /** Open the composer on a fresh session's saved draft, with the caret at its end. */
    const load = async (text: string, references: readonly object[] = [AGENT]) => {
      // A newer local copy or an older page's debounced save could otherwise overwrite the
      // fixture draft, so each scenario starts on its own clean session.
      await browser.evaluate('localStorage.clear()');
      await browser.send('Page.navigate', { url: 'about:blank' });
      await browser.waitFor(() => browser.evaluate<boolean>(`location.href === 'about:blank'`), {
        label: 'blank page',
      });
      const { body: nextSession } = await createTestSession(booted);
      const nextId = encodeURIComponent(nextSession.id as string);
      const nextUrl = `${booted.server.url}/session/${nextId}`;
      const saved = await booted.call(`/api/sessions/${nextId}/draft`, {
        method: 'PUT',
        body: JSON.stringify({ text, references }),
      });
      assert.equal(saved.status, 200);
      await browser.goto(nextUrl);
      try {
        await browser.waitFor(
          () => browser.evaluate<boolean>(`!!${EDITOR}?.querySelector('[data-mention-id] button')`),
          { label: `the chip for ${JSON.stringify(text)}` },
        );
      } catch (err) {
        const state = await browser
          .evaluate<string>(
            `JSON.stringify({ href: location.href, hasEditor: !!${EDITOR}, promptText: ${EDITOR}?.dataset.promptText, html: ${EDITOR}?.innerHTML?.slice(0, 300), body: document.body.innerText.slice(0, 200) })`,
          )
          .catch((e: unknown) => String(e));
        const remote = await booted.call(`/api/sessions/${nextId}/draft`).catch((e: unknown) => String(e));
        throw new Error(
          `${err instanceof Error ? err.message : String(err)} | dom=${state} | draft=${JSON.stringify(remote)}`,
        );
      }
      await caret(text.length === 0 ? 0 : -1);
    };
    const settle = () =>
      browser.evaluate('new Promise((done) => requestAnimationFrame(() => setTimeout(done, 60)))');
    /** `-1`: the end. Otherwise an offset into the first loose text node. */
    const caret = (offset: number) =>
      browser.evaluate(`(() => {
        const editor = ${EDITOR};
        editor.focus();
        const range = document.createRange();
        const text = [...editor.childNodes].find((node) => node.nodeType === 3);
        if (${offset} < 0) { range.selectNodeContents(editor); range.collapse(false); }
        else { range.setStart(text, ${offset}); range.collapse(true); }
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      })()`);
    const type = async (text: string) => {
      await browser.send('Input.insertText', { text });
      await settle();
    };
    const backspace = async (modifiers = 0) => {
      for (const kind of ['keyDown', 'keyUp']) {
        await browser.send('Input.dispatchKeyEvent', { type: kind, ...BACKSPACE, modifiers });
      }
      await settle();
    };
    const draft = () =>
      browser.evaluate<{ text: string; chips: number }>(
        `({ text: ${EDITOR}.dataset.promptText, chips: ${EDITOR}.querySelectorAll('[data-mention-id]').length })`,
      );
    /** Clipboard events carry the data a real copy, cut or paste would. */
    const clipboard = async (kind: 'copy' | 'cut' | 'paste', text = '') => {
      const result = await browser.evaluate<string>(`(() => {
        const data = new DataTransfer();
        data.setData('text/plain', ${JSON.stringify(text)});
        ${EDITOR}.dispatchEvent(new ClipboardEvent('${kind}', { clipboardData: data, bubbles: true, cancelable: true }));
        return data.getData('text/plain');
      })()`);
      await settle();
      return result;
    };
    const selectAll = () =>
      browser.evaluate(`(() => { ${EDITOR}.focus(); getSelection().selectAllChildren(${EDITOR}); })()`);

    // Long names and labels stay inside the chip, at desktop and phone widths.
    await load('@spawn:long @sel ', [AGENT, SELECTION]);
    for (const width of [1280, 360]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settle();
      const spilled = await browser.evaluate<number>(`
        [...document.querySelectorAll('[data-ui="composer-reference-chip"]')].flatMap((chip) => {
          const box = chip.getBoundingClientRect();
          return [...chip.querySelectorAll('button, span, svg')].filter((part) => {
            const inner = part.getBoundingClientRect();
            return inner.width > 0 && !part.closest('.truncate') && (inner.right > box.right + 1 || inner.left < box.left - 1);
          });
        }).length`);
      assert.equal(spilled, 0, `nothing outside a chip at ${width}px`);
    }
    await browser.send('Emulation.clearDeviceMetricsOverride', {});

    await load('@spawn:long');
    await type('x');
    assert.deepEqual(await draft(), { text: '@spawn:long x', chips: 1 }, 'typed after a chip');

    await load('@spawn:long ');
    await backspace();
    assert.deepEqual(await draft(), { text: '@spawn:long', chips: 1 }, 'no phantom line');
    const paletteOpen = await browser.evaluate<string>(`${EDITOR}.getAttribute('aria-expanded')`);
    assert.equal(paletteOpen, 'false', "a chip's own @ opens no search");
    await backspace();
    assert.deepEqual(await draft(), { text: '', chips: 0 }, 'the next backspace removes the chip');

    await load('@spawn:long word');
    await caret(1);
    await backspace();
    assert.deepEqual(await draft(), { text: '@spawn:long word', chips: 1 }, 'still spaced apart');

    await load('@spawn:long @sel', [AGENT, SELECTION]);
    await caret(1);
    await backspace();
    assert.equal((await draft()).chips, 2, 'two chips never fuse');

    await load('keep @spawn:long ');
    await backspace();
    await backspace(CTRL);
    assert.equal((await draft()).chips, 0, 'deleting by word removes the whole chip');

    // Removing a chip with the mouse leaves the rest of the draft, and the caret, alone.
    await load('one  two\n    code @spawn:long end');
    await caret(2);
    const cross = await browser.evaluate<{ x: number; y: number }>(`(() => {
      const box = ${EDITOR}.querySelector('button[aria-label^="Remove"]').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    for (const kind of ['mousePressed', 'mouseReleased']) {
      await browser.send('Input.dispatchMouseEvent', { type: kind, ...cross, button: 'left', clickCount: 1 });
    }
    await settle();
    await type('X');
    assert.deepEqual(await draft(), { text: 'onXe  two\n    code end', chips: 0 });

    await load('see @spawn:long now');
    await selectAll();
    assert.equal(await clipboard('copy'), 'see @spawn:long now');
    assert.equal(await clipboard('cut'), 'see @spawn:long now');
    assert.equal((await draft()).text, '');
    await clipboard('paste', '@spawn:long');
    assert.deepEqual(await draft(), { text: '@spawn:long', chips: 1 }, 'a cut chip pastes back');
    await clipboard('paste', 'next');
    assert.deepEqual(await draft(), { text: '@spawn:long next', chips: 1 }, 'paste against a chip');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
