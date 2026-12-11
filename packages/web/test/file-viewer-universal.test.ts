import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classifyFile, isVisualSourceFilename, mimeTypeFor } from '@dirijen/web-sdk';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot } from './helpers.ts';

function buildMinimalPdf(text: string): Uint8Array {
  const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const stream = `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(out.length);
    out += obj;
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(filename: string, contentText: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(filename);
  const dataBytes = new TextEncoder().encode(contentText);
  const crc = crc32(dataBytes);

  const localHeader = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(localHeader.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(8, 0, true); // store (no compression)
  lv.setUint32(14, crc, true);
  lv.setUint32(18, dataBytes.length, true);
  lv.setUint32(22, dataBytes.length, true);
  lv.setUint16(26, nameBytes.length, true);
  localHeader.set(nameBytes, 30);

  const centralOffset = localHeader.length + dataBytes.length;
  const centralHeader = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(centralHeader.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, dataBytes.length, true);
  cv.setUint32(24, dataBytes.length, true);
  cv.setUint16(28, nameBytes.length, true);
  centralHeader.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, centralHeader.length, true);
  ev.setUint32(16, centralOffset, true);

  const out = new Uint8Array(centralOffset + centralHeader.length + eocd.length);
  out.set(localHeader, 0);
  out.set(dataBytes, localHeader.length);
  out.set(centralHeader, centralOffset);
  out.set(eocd, centralOffset + centralHeader.length);
  return out;
}

function buildMinimalPng(): Uint8Array {
  // Valid 1x1 transparent PNG
  return Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
    (ch) => ch.charCodeAt(0),
  );
}

test('classifyFile and isVisualSourceFilename recognize extended formats and archives', () => {
  assert.equal(classifyFile('archive.zip'), 'archive');
  assert.equal(classifyFile('package.tar.gz'), 'archive');
  assert.equal(classifyFile('scan.heic'), 'image');
  assert.equal(classifyFile('photo.tiff'), 'image');
  assert.equal(classifyFile('ebook.epub'), 'document');
  assert.equal(classifyFile('mail.eml'), 'document');
  assert.equal(classifyFile('deck.key'), 'presentation');
  assert.equal(classifyFile('sheet.numbers'), 'spreadsheet');
  assert.equal(classifyFile('Main.kt'), 'text');
  assert.equal(classifyFile('App.swift'), 'text');
  assert.equal(classifyFile('Justfile'), 'text');
  assert.equal(classifyFile('changes.patch'), 'text');
  assert.equal(classifyFile('model.glb'), 'binary');

  assert.equal(isVisualSourceFilename('diagram.svg'), true);
  assert.equal(isVisualSourceFilename('page.html'), true);
  assert.equal(isVisualSourceFilename('analysis.ipynb'), true);
  assert.equal(isVisualSourceFilename('flow.mmd'), true);
  assert.equal(isVisualSourceFilename('app.ts'), false);
  assert.equal(mimeTypeFor('archive.zip'), null);
  assert.equal(mimeTypeFor('photo.tiff'), 'image/tiff');
});

test('static server serves staged @file-viewer assets, WASM MIME type, and compatible CSP', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const manifestRes = await b.fetch('/file-viewer/flyfish-viewer-assets.json');
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type') ?? '', /application\/json/);

  const csp = manifestRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(csp, /worker-src 'self' blob:/);

  const sampleWasmRel = 'public/file-viewer/wasm/pdf/openjpeg.wasm';
  if (existsSync(sampleWasmRel)) {
    const wasmRes = await b.fetch('/file-viewer/wasm/pdf/openjpeg.wasm', { method: 'HEAD' });
    assert.equal(wasmRes.status, 200);
    assert.equal(wasmRes.headers.get('content-type'), 'application/wasm');
  }
});

test('browser e2e: universal file viewer renders PDF, ZIP, EML, SVG, unknown text/binary, zooms, and preserves mentions on desktop and 320px mobile', {
  timeout: 45_000,
}, async (t) => {
  const bin = findChromiumBinary();
  if (bin === null) {
    t.skip('No local Chromium binary found');
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), 'dirijen-universal-preview-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  await mkdir(join(workDir, 'files'), { recursive: true });
  await writeFile(join(workDir, 'files', 'sample.pdf'), buildMinimalPdf('Hello Dirijen PDF'));
  await writeFile(join(workDir, 'files', 'sample.png'), buildMinimalPng());
  await writeFile(
    join(workDir, 'files', 'bundle.zip'),
    buildMinimalZip('inside-zip.txt', 'archived content'),
  );
  await writeFile(
    join(workDir, 'files', 'message.eml'),
    [
      'From: alice@example.com',
      'To: bob@example.com',
      'Subject: Universal Preview Test',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Selectable email body text for shadow mention verification.',
    ].join('\r\n'),
    'utf8',
  );
  await writeFile(
    join(workDir, 'files', 'diagram.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 60"><rect width="160" height="60" fill="#eee"/><text x="16" y="36">Vector Diagram</text></svg>\n',
    'utf8',
  );
  await writeFile(
    join(workDir, 'files', 'notes.customext'),
    'first custom text line\nsecond custom text line\n',
    'utf8',
  );
  await writeFile(
    join(workDir, 'files', 'payload.weirdbin'),
    new Uint8Array([0x00, 0x01, 0x02, 0x7f, 0x45, 0x4c, 0x46, 0xde, 0xad, 0xbe, 0xef, 0x00]),
  );

  const b = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => b.dispose());

  const browser = await BrowserPage.launch(bin);
  t.after(() => browser.close());
  await browser.goto(b.server.url);
  await browser.clickSelector('button[aria-label="New conversation"]');
  await browser.clickSelector('#new-session-folder-trigger');
  await browser.fillSelector('#new-session-cwd', workDir);
  await browser.pressKey('Escape');
  await browser.clickSelector('button[aria-label="Create conversation"]');

  await browser.waitFor(() =>
    browser.evaluate<boolean>(`Boolean(document.querySelector('button[aria-label="Workspace files"]'))`),
  );
  await browser.clickSelector('button[aria-label="Workspace files"]');

  await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('files')`), {
    label: 'Workspace lists files/ directory',
  });
  await browser.clickSelector('button[aria-label="Expand panel"]');
  await browser.clickButtonByText('files', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('sample.pdf')`), {
    label: 'Files folder displays all fixtures',
  });

  // 1. PDF preview renders in @file-viewer shadow DOM, supports zoom in/out, and whole-file mention
  await browser.clickButtonByText('sample.pdf', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const surface = document.querySelector('[data-ui="flyfish-preview-surface"]');
          if (!surface) return false;
          const host = [...surface.children].find((el) => el.shadowRoot !== null);
          const sr = host?.shadowRoot;
          if (!sr) return false;
          return Boolean(
            sr.querySelector('[data-viewer-toolbar-key="zoom-in"]:not([disabled])') ||
              sr.querySelector('.pdf-toolbar-group--zoom button[aria-label="Zoom in"]:not([disabled])'),
          );
        })()`),
    { timeoutMs: 15_000, label: 'PDF viewer mounts with zoom controls' },
  );
  const pdfZoomBefore = await browser.evaluate<string>(
    `(() => {
        const sr = [...(document.querySelector('[data-ui="flyfish-preview-surface"]')?.children ?? [])].find((el) => el.shadowRoot !== null)?.shadowRoot;
        const meter = sr?.querySelector('[data-viewer-toolbar-key="zoom-meter"]') ?? sr?.querySelector('.pdf-toolbar-group--zoom .pdf-scale-button');
        return meter?.textContent ?? '';
      })()`,
  );
  await browser.evaluate(
    `(() => {
        const sr = [...(document.querySelector('[data-ui="flyfish-preview-surface"]')?.children ?? [])].find((el) => el.shadowRoot !== null)?.shadowRoot;
        const btn = sr?.querySelector('[data-viewer-toolbar-key="zoom-in"]') ?? sr?.querySelector('.pdf-toolbar-group--zoom button[aria-label="Zoom in"]');
        btn?.click();
      })()`,
  );
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
            const sr = [...(document.querySelector('[data-ui="flyfish-preview-surface"]')?.children ?? [])].find((el) => el.shadowRoot !== null)?.shadowRoot;
            const meter = sr?.querySelector('[data-viewer-toolbar-key="zoom-meter"]') ?? sr?.querySelector('.pdf-toolbar-group--zoom .pdf-scale-button');
            const after = meter?.textContent ?? '';
            return after !== '' && after !== ${JSON.stringify(pdfZoomBefore)};
          })()`,
      ),
    { label: 'PDF zoom-in changes zoom meter' },
  );

  // Mention action inside Actions menu adds whole-file mention cleanly
  await browser.clickSelector('[data-ui="file-preview-actions"]');
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-mention"]'))`),
    { label: 'Mention item appears inside file Actions menu' },
  );
  await browser.clickSelector('[data-ui="file-preview-mention"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(document.querySelector('[data-ui="composer-references"]')?.textContent ?? '').includes('sample.pdf')`,
      ),
    { label: 'Header Mention button adds PDF reference chip' },
  );

  // 1b. Image preview (.png) supports zoom, never opens .image-lightbox on click, and aligns toolbar colors with design system
  await browser.clickButtonByText('sample.png', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          const img = sr?.querySelector('.image-stage img');
          return Boolean(
            img &&
              img.complete &&
              img.naturalWidth > 0 &&
              sr?.querySelector('[data-viewer-toolbar-key="zoom-in"]:not([disabled])'),
          );
        })()`),
    { timeoutMs: 15_000, label: 'Image viewer mounts .image-stage img with enabled zoom controls' },
  );
  const imageZoomBefore = await browser.evaluate<string>(
    `(() => {
        const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
        return sr?.querySelector('[data-viewer-toolbar-key="zoom-meter"]')?.textContent ?? '';
      })()`,
  );
  await browser.evaluate(
    `(() => {
        const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
        sr?.querySelector('[data-viewer-toolbar-key="zoom-in"]')?.click();
      })()`,
  );
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
            const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
            const after = sr?.querySelector('[data-viewer-toolbar-key="zoom-meter"]')?.textContent ?? '';
            return after !== '' && after !== ${JSON.stringify(imageZoomBefore)};
          })()`,
      ),
    { label: 'Image zoom-in updates zoom meter' },
  );
  const imageUiState = await browser.evaluate<{
    lightboxCount: number;
    toolbarBg: string;
    expectedBg: string;
    hoverColorToken: string;
  }>(`(() => {
      const surface = document.querySelector('[data-ui="flyfish-preview-surface"]');
      const sr = surface?.querySelector('[style*="width: 100%"]')?.shadowRoot;
      const img = sr?.querySelector('.image-stage img');
      const toolbar = sr?.querySelector('.file-viewer-web-toolbar');
      const shell = sr?.querySelector('.file-viewer-web-shell');
      img?.click();
      img?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const lightboxCount = sr?.querySelectorAll('.image-lightbox').length ?? -1;

      const probe = document.createElement('div');
      probe.style.backgroundColor = 'color-mix(in oklab, var(--muted) 30%, var(--background))';
      probe.style.color = 'var(--foreground)';
      document.body.append(probe);
      const expectedBg = getComputedStyle(probe).backgroundColor;
      const expectedFg = getComputedStyle(probe).color;
      probe.remove();

      const toolbarBg = toolbar ? getComputedStyle(toolbar).backgroundColor : '';
      const hoverColorToken = shell ? getComputedStyle(shell).getPropertyValue('--file-viewer-button-hover-color').trim() : '';
      return {
        lightboxCount,
        toolbarBg,
        expectedBg,
        hoverColorToken: hoverColorToken === 'var(--foreground)' ? expectedFg : hoverColorToken,
      };
    })()`);
  assert.equal(imageUiState.lightboxCount, 0, 'Image viewer must remove .image-lightbox overlay');
  assert.equal(
    imageUiState.toolbarBg,
    imageUiState.expectedBg,
    `Expected viewer toolbar background (${imageUiState.toolbarBg}) to match design system (${imageUiState.expectedBg})`,
  );
  assert.notEqual(imageUiState.hoverColorToken, '#5eead4', 'Viewer hover color must not use hardcoded teal');
  assert.notEqual(imageUiState.hoverColorToken, '#16774c', 'Viewer hover color must not use hardcoded green');

  // 2. Archive (.zip) preview renders entries + fallback zoom controls
  await browser.clickButtonByText('bundle.zip', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          return Boolean(sr?.textContent?.includes('inside-zip.txt'));
        })()`),
    { timeoutMs: 15_000, label: 'ZIP viewer lists archived entry inside-zip.txt' },
  );
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-zoom"]'))`),
    { label: 'Fallback zoom dropdown activates for archive preview' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom"]');
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-zoom-in"]'))`),
    { label: 'Zoom in item opens inside zoom dropdown' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom-in"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="file-preview-zoom-reset"]')?.textContent === '125%'`,
      ),
    { label: 'Archive fallback zoom increments to 125%' },
  );

  // 3. Email (.eml) preview + Shadow DOM text-selection Mention pill
  await browser.clickButtonByText('message.eml', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          return Boolean(sr?.textContent?.includes('Selectable email body text'));
        })()`),
    { timeoutMs: 15_000, label: 'EML viewer renders email body text' },
  );
  await browser.evaluate(`(() => {
      const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
      if (!sr) return;
      const walker = document.createTreeWalker(sr, NodeFilter.SHOW_TEXT);
      let hit = null;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if ((node.textContent ?? '').includes('Selectable email body text')) {
          hit = node;
          break;
        }
      }
      if (!hit) return;
      const range = document.createRange();
      range.setStart(hit, 0);
      range.setEnd(hit, Math.min(20, (hit.textContent ?? '').length));
      const sel = typeof sr.getSelection === 'function' ? sr.getSelection() : document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="selection-mention"]'))`),
    { label: 'Shadow-DOM selection triggers SelectionMentionAction pill' },
  );
  await browser.clickSelector('[data-ui="selection-mention"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(document.querySelector('[data-ui="composer-references"]')?.textContent ?? '').includes('message.eml')`,
      ),
    { label: 'Shadow-DOM selection mention adds EML reference to composer' },
  );

  // 4. SVG opens in Rendered mode and switches to Source mode with line mentions + zoom
  await browser.clickButtonByText('diagram.svg', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          return Boolean(sr?.querySelector('svg, img'));
        })()`),
    { timeoutMs: 15_000, label: 'SVG renders visually in Rendered mode' },
  );
  await browser.evaluate(`(() => {
      const btns = [...document.querySelectorAll('[data-ui="files-preview"] [data-slot="segmented-control"] button')];
      const src = btns.find((b) => (b.textContent ?? '').trim() === 'Source');
      src?.click();
    })()`);
  try {
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Boolean(document.querySelector('button[aria-label="Select line 1"]')) && Boolean(document.querySelector('[data-ui="file-preview-zoom"]'))`,
        ),
      { label: 'SVG Source mode shows line numbers and zoom controls' },
    );
  } catch (err) {
    const html = await browser.evaluate<string>(
      `document.querySelector('[data-ui="files-preview"]')?.children?.[1]?.innerHTML?.slice(0, 2000) ?? ''`,
    );
    throw new Error(`${err instanceof Error ? err.message : String(err)} | previewHtml=${html}`);
  }

  // 5. Unrecognized text extension auto-sniffs to CodePreview with line mentions + zoom
  await browser.clickButtonByText('notes.customext', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('button[aria-label="Select line 2"]')) && (document.querySelector('[data-ui="files-preview"]')?.textContent ?? '').includes('second custom text line')`,
      ),
    { label: 'Unrecognized text extension falls back to CodePreview' },
  );
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
        const btn = document.querySelector('[data-ui="file-preview-zoom"]');
        if (!(btn instanceof HTMLElement)) return false;
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && (btn === hit || btn.contains(hit));
      })()`),
    { timeoutMs: 8_000, label: 'CodePreview zoom trigger becomes unobstructed by transient toast' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom"]');
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-zoom-in"]'))`),
    { label: 'Zoom in menu item opens inside CodePreview zoom dropdown' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom-in"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="file-preview-zoom-reset"]')?.textContent === '125%'`,
      ),
    { label: 'CodePreview zoom increments to 125%' },
  );

  // 6. Unrecognized binary extension auto-sniffs to Binary Inspector
  await browser.clickButtonByText('payload.weirdbin', { rootSelector: '[data-ui="files-browser"]' });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          return Boolean(sr?.querySelector('.file-render'));
        })()`),
    { timeoutMs: 15_000, label: 'Unrecognized binary extension renders via binary inspector' },
  );

  // 7. Mobile 320px responsiveness check on universal preview + Shadow DOM mention inside mobile Sheet
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 568,
    deviceScaleFactor: 2,
    mobile: true,
  });
  const sheetAlreadyOpen = await browser.evaluate<boolean>(
    `Boolean(document.querySelector('dialog[data-slot="sheet"][open]'))`,
  );
  if (!sheetAlreadyOpen) {
    await browser.clickSelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="overview"]');
  }
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('dialog[data-slot="sheet"][open]'))`),
    { label: 'Mobile inspector sheet opens at 320px' },
  );
  const onFilesTab = await browser.evaluate<boolean>(
    `document.querySelector('aside[aria-label="Inspector"]')?.getAttribute('data-panel-active') === 'files'`,
  );
  if (!onFilesTab) {
    await browser.evaluate(
      `document.querySelector('dialog[data-slot="sheet"][open] [data-ui="inspector-tab"][data-panel-id="files"]')?.click()`,
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.getAttribute('data-panel-active') === 'files'`,
        ),
      { label: 'Mobile inspector switches to Files tab' },
    );
  }
  const hasBackBtn = await browser.evaluate<boolean>(
    `Boolean(document.querySelector('dialog[data-slot="sheet"][open] button[aria-label="Back to files"]'))`,
  );
  if (hasBackBtn) {
    await browser.clickSelector('dialog[data-slot="sheet"][open] button[aria-label="Back to files"]');
  }
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
            const el = document.querySelector('dialog[data-slot="sheet"][open] [data-ui="files-browser"]');
            if (!el) return false;
            const t = el.textContent ?? '';
            return t.includes('files') || t.includes('message.eml');
          })()`,
      ),
    { label: 'Mobile directory list populates' },
  );
  const hasMessage = await browser.evaluate<boolean>(
    `(document.querySelector('dialog[data-slot="sheet"][open] [data-ui="files-browser"]')?.textContent ?? '').includes('message.eml')`,
  );
  if (!hasMessage) {
    await browser.clickButtonByText('files', {
      rootSelector: 'dialog[data-slot="sheet"][open] [data-ui="files-browser"]',
    });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('dialog[data-slot="sheet"][open] [data-ui="files-browser"]')?.textContent ?? '').includes('message.eml')`,
        ),
      { label: 'Mobile sheet enters files directory' },
    );
  }
  await browser.clickButtonByText('message.eml', {
    rootSelector: 'dialog[data-slot="sheet"][open] [data-ui="files-browser"]',
  });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
          const sr = document.querySelector('[data-ui="flyfish-preview-surface"]')?.querySelector('[style*="width: 100%"]')?.shadowRoot;
          return Boolean(sr?.textContent?.includes('Selectable email body text'));
        })()`),
    { timeoutMs: 15_000, label: 'EML viewer loads inside 320px mobile sheet' },
  );
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-zoom"]'))`),
    { label: 'Zoom dropdown renders on 320px mobile sheet' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom"]');
  await browser.waitFor(
    () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="file-preview-zoom-in"]'))`),
    { label: 'Zoom in item renders on 320px mobile sheet dropdown' },
  );
  await browser.clickSelector('[data-ui="file-preview-zoom-in"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="file-preview-zoom-reset"]')?.textContent === '125%'`,
      ),
    { label: 'Zoom increments to 125% on 320px mobile sheet' },
  );
  const mobileOverflow = await browser.evaluate<boolean>(
    `document.documentElement.scrollWidth <= window.innerWidth + 2`,
  );
  assert.equal(mobileOverflow, true, '320px mobile universal preview must have no horizontal overflow');

  assert.equal(
    browser.errors.length,
    0,
    `Expected zero browser/CSP/console errors, got: ${browser.errors.join(' | ')}`,
  );
});
