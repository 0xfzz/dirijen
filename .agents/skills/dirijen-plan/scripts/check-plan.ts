#!/usr/bin/env bun
/**
 * Check dirijen-plan documents: consistent status, version, tasks and IDs
 * (`plan-state.ts`), and valid, readable ```mermaid blocks.
 *
 * Plans stay pure Markdown with inline ```mermaid blocks (natively rendered in
 * Markdown viewers and directly readable by text-only AI agents). This script
 * never modifies the plan and never writes PNGs into `.artifact/`:
 *   1. Parses every top-level ```mermaid block with official Mermaid.
 *   2. Renders each diagram in headless Chromium to measure real layout geometry
 *      (width, height, aspect ratio, node count, and clipped label overflow).
 *   3. Saves temporary 2x preview PNGs into the OS temp directory (unless
 *      `--no-preview` is passed) so you can visually inspect every diagram and
 *      iterate until readable.
 *
 * Self-contained: dependencies live in this folder's package.json and are
 * installed here on first run, never into the repository workspace.
 *
 * Usage (from the repository root):
 *   bun .agents/skills/dirijen-plan/scripts/check-plan.ts [plan.md ...]
 *   bun .agents/skills/dirijen-plan/scripts/check-plan.ts --no-preview [plan.md ...]
 */

import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join, relative } from 'node:path';
import { planStateFindings } from './plan-state.ts';

const SCRIPT_DIR = import.meta.dir;
const CAPTION_LINE = /^\*\*(.+?)\*\*\s*$/;
const DIAGRAM_ID = /^([A-Z]+-\d+)/;

/** Advisory readability heuristics (SKILL.md §5). */
const READABILITY = {
  maxCssWidth: 1600,
  maxCssHeight: 2000,
  maxAspectRatio: 4.5,
  maxNodes: 12,
} as const;

interface MermaidBlock {
  readonly open: number;
  readonly close: number;
  readonly source: string;
  readonly caption: string;
  readonly id: string;
}

interface RenderMetrics {
  readonly width: number;
  readonly height: number;
  readonly nodes: number;
  readonly clippedLabels: number;
  readonly isTimeline: boolean;
}

// ── dependency & browser bootstrap ──────────────────────────────────────────

function ensureDependencies(): void {
  if (existsSync(join(SCRIPT_DIR, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'))) return;
  console.log('Installing skill-local Mermaid verifier dependencies (first run)...');
  const result = Bun.spawnSync(['bun', 'install', '--frozen-lockfile'], {
    cwd: SCRIPT_DIR,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) throw new Error(`bun install failed in ${SCRIPT_DIR}`);
}

function findBrowserExecutable(): string | undefined {
  const envPath = process.env.MERMAID_BROWSER_PATH ?? process.env.CHROME_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  for (const bin of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    const resolved = Bun.which(bin);
    if (resolved) return resolved;
  }
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(macChrome)) return macChrome;
  const cacheDir = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cacheDir)) {
    const dirs = readdirSync(cacheDir)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const rel of [
        'chrome-linux64/chrome',
        'chrome-linux/chrome',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ]) {
        const candidate = join(cacheDir, d, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

// ── markdown parsing ────────────────────────────────────────────────────────

function captionAbove(lines: readonly string[], fence: number): string {
  for (let i = fence - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? '';
    if (line === '') continue;
    return CAPTION_LINE.exec(line)?.[1]?.trim() ?? '';
  }
  return '';
}

/** Top-level ```mermaid blocks only; fences nested inside longer template fences are skipped. */
export function findMermaidBlocks(lines: readonly string[]): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  let openFence: string | null = null;
  let blockStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i] ?? '');
    if (fence === null) continue;
    const [, marker = '', info = ''] = fence;
    if (openFence === null) {
      openFence = marker;
      blockStart = marker === '```' && info.trim() === 'mermaid' ? i : -1;
      continue;
    }
    if (marker[0] !== openFence[0] || marker.length < openFence.length || info.trim() !== '') continue;
    if (blockStart >= 0) {
      const caption = captionAbove(lines, blockStart);
      const id = DIAGRAM_ID.exec(caption)?.[1] ?? `diagram-${blocks.length + 1}`;
      blocks.push({ open: blockStart, close: i, source: lines.slice(blockStart + 1, i).join('\n'), caption, id });
    }
    openFence = null;
    blockStart = -1;
  }
  return blocks;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Advisory readability findings for one rendered diagram. */
export function readabilityFindings(metrics: RenderMetrics): string[] {
  const ratio = Math.max(metrics.width, 1) / Math.max(metrics.height, 1);
  const findings: string[] = [];
  if (metrics.width > READABILITY.maxCssWidth) {
    findings.push(`too wide (${metrics.width}px): split diagram or switch to TD`);
  }
  if (metrics.height > READABILITY.maxCssHeight) {
    findings.push(`too tall (${metrics.height}px): split diagram or switch to LR`);
  }
  if (!metrics.isTimeline && (ratio > READABILITY.maxAspectRatio || 1 / ratio > READABILITY.maxAspectRatio)) {
    findings.push(`extreme aspect ratio (${metrics.width}x${metrics.height}): change direction or split`);
  }
  if (metrics.nodes > READABILITY.maxNodes) {
    findings.push(`${metrics.nodes} nodes (> ${READABILITY.maxNodes}): split into two focused diagrams`);
  }
  if (metrics.clippedLabels > 0) {
    findings.push(`${metrics.clippedLabels} clipped label(s): shorten text or add <br/> line breaks`);
  }
  return findings;
}

// ── browser harness ─────────────────────────────────────────────────────────

async function checkState(targets: readonly string[]): Promise<number> {
  let failures = 0;
  for (const target of targets) {
    for (const finding of planStateFindings(await readFile(target, 'utf8'))) {
      console.error(`${target}: ${finding}`);
      failures++;
    }
  }
  return failures > 0 ? 1 : 0;
}

/** Starts a browser only when there is a diagram to look at. */
async function checkDiagrams(targets: readonly string[], writePreviews: boolean): Promise<number> {
  const withDiagrams: string[] = [];
  for (const target of targets) {
    const lines = (await readFile(target, 'utf8')).split(/\r?\n/);
    if (findMermaidBlocks(lines).length > 0) withDiagrams.push(target);
  }
  if (withDiagrams.length === 0) {
    console.log('No Mermaid diagrams to check.');
    return 0;
  }
  return renderDiagrams(withDiagrams, writePreviews);
}

async function renderDiagrams(targets: readonly string[], writePreviews: boolean): Promise<number> {
  ensureDependencies();
  const { chromium } = await import('playwright-core');
  const executablePath = findBrowserExecutable();
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
  } catch (err) {
    console.error(
      'Failed to launch Chromium for Mermaid verification. Install Chromium (`bunx playwright-core install chromium`) or set MERMAID_BROWSER_PATH.',
    );
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  const errors: string[] = [];
  const previews: string[] = [];
  let totalBlocks = 0;

  try {
    const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1800, height: 1200 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html><head><style>
      body { margin: 0; background: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      #wrap { display: inline-block; padding: 24px; background: #ffffff; }
    </style></head><body><div id="wrap"></div></body></html>`);
    await page.addScriptTag({ path: join(SCRIPT_DIR, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js') });
    await page.evaluate(() => {
      const m = (window as unknown as { mermaid: { initialize(cfg: object): void } }).mermaid;
      m.initialize({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'loose',
        flowchart: { useMaxWidth: false },
        sequence: { useMaxWidth: false },
        class: { useMaxWidth: false },
        state: { useMaxWidth: false },
        er: { useMaxWidth: false },
        gantt: { useMaxWidth: false },
      });
    });

    let renderSeq = 0;
    for (const planPath of targets) {
      const raw = await readFile(planPath, 'utf8');
      const blocks = findMermaidBlocks(raw.split(/\r?\n/));
      totalBlocks += blocks.length;
      if (blocks.length === 0) continue;

      const stem = slug(basename(planPath, extname(planPath))) || 'plan';
      const previewDir = join(tmpdir(), 'dirijen-plan-preview', stem);
      if (writePreviews) {
        await rm(previewDir, { recursive: true, force: true });
        await mkdir(previewDir, { recursive: true });
      }

      const usedIds = new Map<string, number>();
      const planReviews: string[] = [];
      const planPreviews: string[] = [];

      for (const block of blocks) {
        const count = (usedIds.get(block.id) ?? 0) + 1;
        usedIds.set(block.id, count);
        const fileId = count === 1 ? slug(block.id) : `${slug(block.id)}-${count}`;
        const domId = `mmd_${++renderSeq}`;

        const result = await page.evaluate(
          async ({ id, src }) => {
            const m = (
              window as unknown as {
                mermaid: {
                  parse(text: string): Promise<unknown>;
                  render(renderId: string, text: string): Promise<{ svg: string }>;
                };
              }
            ).mermaid;
            const wrap = document.getElementById('wrap');
            if (!wrap) return { ok: false as const, error: 'Missing #wrap element' };
            try {
              await m.parse(src);
              const { svg } = await m.render(id, src);
              wrap.innerHTML = svg;
              const svgEl = wrap.querySelector('svg');
              if (!svgEl) return { ok: false as const, error: 'Mermaid produced no <svg>' };
              const vb = svgEl.viewBox?.baseVal;
              if (vb && vb.width > 0 && vb.height > 0) {
                svgEl.style.width = `${Math.ceil(vb.width)}px`;
                svgEl.style.height = `${Math.ceil(vb.height)}px`;
                svgEl.style.maxWidth = 'none';
              }
              const rect = svgEl.getBoundingClientRect();
              const nodes = svgEl.querySelectorAll(
                '.node, .actor-top, .classGroup, .statediagram-state, .entityBox, rect.task',
              ).length;
              let clippedLabels = 0;
              for (const fo of svgEl.querySelectorAll('foreignObject')) {
                const inner = fo.firstElementChild as HTMLElement | null;
                if (!inner) continue;
                if (inner.scrollWidth > inner.clientWidth + 4 || inner.scrollHeight > inner.clientHeight + 4) {
                  clippedLabels++;
                }
              }
              return {
                ok: true as const,
                metrics: {
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                  nodes,
                  clippedLabels,
                  isTimeline: /^\s*gantt\b/m.test(src),
                },
              };
            } catch (err) {
              wrap.innerHTML = '';
              return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
            }
          },
          { id: domId, src: block.source },
        );

        if (!result.ok) {
          errors.push(`${planPath}:${block.open + 1} ${block.id} error: ${result.error}`);
          continue;
        }

        const findings = readabilityFindings(result.metrics);
        for (const f of findings) planReviews.push(`REVIEW ${block.id} (${fileId}.png): ${f}`);

        if (writePreviews) {
          const outPath = join(previewDir, `${fileId}.png`);
          await page.locator('#wrap').screenshot({ path: outPath });
          planPreviews.push(`${outPath} (${result.metrics.width}x${result.metrics.height}, ${result.metrics.nodes} nodes)`);
          previews.push(outPath);
        }
      }

      console.log(`${relative(process.cwd(), planPath)}: ${blocks.length} Mermaid diagram(s) checked`);
      for (const p of planPreviews) console.log(`  preview: ${p}`);
      for (const r of planReviews) console.warn(r);
    }
  } finally {
    await browser.close();
  }

  for (const err of errors) console.error(err);
  if (errors.length > 0) {
    console.error(`${errors.length} Mermaid error(s); fix them before review.`);
    return 1;
  }
  if (writePreviews && previews.length > 0) {
    console.log(
      `Mermaid OK (${totalBlocks} diagram(s)). Next: visually inspect every temporary preview above for readability (SKILL.md §5).`,
    );
  } else {
    console.log(`Mermaid check OK: ${totalBlocks} diagram(s) across ${targets.length} file(s).`);
  }
  return 0;
}

async function defaultPlans(): Promise<string[]> {
  const dir = '.artifact';
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));
}

async function main(argv: readonly string[]): Promise<number> {
  const writePreviews = !argv.includes('--no-preview');
  const plans = argv.filter((a) => !a.startsWith('--'));
  const targets = plans.length > 0 ? plans : await defaultPlans();
  if (targets.length === 0) {
    console.log('No plan files found.');
    return 0;
  }
  const state = await checkState(targets);
  return Math.max(state, await checkDiagrams(targets, writePreviews));
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
