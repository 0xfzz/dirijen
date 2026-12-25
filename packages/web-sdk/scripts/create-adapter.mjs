#!/usr/bin/env bun
/**
 * Scaffold a BYO harness.
 *
 *   bun run adapter:create "My Harness"
 *   bun run adapter:create "My Harness" --dir ./somewhere
 *
 * Writes a package the host can discover and load today — not a stub. The
 * generated `src/index.ts` implements the Dirijen port with zero dependencies
 * (a child process, stdin/stdout, one JSON envelope) so the first `probe` and the
 * first turn already succeed; everything else is where the author takes it.
 *
 * Nothing here is harness-specific: the id, label, icons, and settings schema come
 * from the arguments and the manifest, which is the same manifest the host reads.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, CONTRACT_VERSION } from '@dirijen/platform/config';
import { readAdapterManifestResult, readPackageJsonResult } from '../src/plugins/manifest-reader.ts';
import { displayNameFor, parseScaffoldArgs, slugifyId, writeFileIfAbsent } from './scaffold-shared.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');

async function readWorkspacePackage(relativePath) {
  const result = await readPackageJsonResult(resolve(REPO_ROOT, relativePath));
  if (result.pkg === null) throw new Error(`cannot read package manifest at ${relativePath}/package.json`);
  return result.pkg;
}

function rangeOf(value, fallback = '*') {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const trimmed = value.trim();
  return /^[\^~<>=*]/.test(trimmed) ? trimmed : `^${trimmed}`;
}

/**
 * The two neutral marks, inlined.
 *
 * Copying them out of `packages/web/public` made this script depend on another
 * package's gitignored build output, so a clean checkout crashed with ENOENT.
 */
const NEUTRAL_ICONS = {
  light: `<svg width="24" height="24" role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><title>Agent</title><path fill="#6E7681" fill-rule="evenodd" d="M64 32h128a32 32 0 0 1 32 32v128a32 32 0 0 1-32 32H64a32 32 0 0 1-32-32V64a32 32 0 0 1 32-32Zm0 16a16 16 0 0 0-16 16v128a16 16 0 0 0 16 16h128a16 16 0 0 0 16-16V64a16 16 0 0 0-16-16H64Zm64 32 48 48-48 48-48-48 48-48Zm0 22.6L105.6 128l22.4 25.4 22.4-25.4L128 102.6Z"/></svg>\n`,
  dark: `<svg width="24" height="24" role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><title>Agent</title><path fill="#8B949E" fill-rule="evenodd" d="M64 32h128a32 32 0 0 1 32 32v128a32 32 0 0 1-32 32H64a32 32 0 0 1-32-32V64a32 32 0 0 1 32-32Zm0 16a16 16 0 0 0-16 16v128a16 16 0 0 0 16 16h128a16 16 0 0 0 16-16V64a16 16 0 0 0-16-16H64Zm64 32 48 48-48 48-48-48 48-48Zm0 22.6L105.6 128l22.4 25.4 22.4-25.4L128 102.6Z"/></svg>\n`,
};

const { name: rawName, dir: explicitDir } = parseScaffoldArgs(process.argv.slice(2));
const id = slugifyId(rawName, 'my-harness');
const displayName = displayNameFor(rawName, 'My Harness');
const target =
  explicitDir === undefined ? resolve(process.cwd(), 'adapters', id) : resolve(process.cwd(), explicitDir);
const binary = id;

const [rootPkg, protocolPkg, platformPkg, webSdkPkg] = await Promise.all([
  readWorkspacePackage('.'),
  readWorkspacePackage('packages/protocol'),
  readWorkspacePackage('packages/platform'),
  readWorkspacePackage('packages/web-sdk'),
]);
const bunEngine = webSdkPkg.engines?.bun ?? rootPkg.engines?.bun ?? '*';

const manifest = {
  id,
  displayName,
  description: `${displayName} for Dirijen.`,
  contractVersion: CONTRACT_VERSION,
  entry: './src/index.ts',
  icons: { light: './assets/icon-light.svg', dark: './assets/icon-dark.svg' },
  settingsSchema: {
    type: 'object',
    properties: {
      binary: {
        type: 'string',
        title: 'Executable path',
        description: 'Use a binary that is not on PATH under its own name.',
      },
      extraArgs: {
        type: 'array',
        items: { type: 'string' },
        title: 'Additional CLI arguments',
      },
    },
    additionalProperties: false,
  },
};

const packageJson = {
  name: `dirijen-harness-${id}`,
  version: APP_VERSION,
  private: true,
  type: 'module',
  description: manifest.description,
  exports: { '.': './src/index.ts' },
  files: ['assets', 'dirijen.adapter.json', 'src'],
  peerDependencies: {
    '@dirijen/protocol': rangeOf(protocolPkg.version),
    '@dirijen/platform': rangeOf(platformPkg.version),
  },
  engines: { bun: bunEngine },
};

// Shared compiler settings template, kept out of the script so one source owns
// the adapter tsconfig shape.
const tsconfig = JSON.parse(await readFile(join(HERE, 'templates', 'adapter-tsconfig.json'), 'utf8'));

const indexTs = `/**
 * ${displayName} — a bring-your-own Dirijen harness.
 *
 * Built on \`defineAdapter\` (contract version + capability defaults) and \`createCtx\`
 * (spawning, line framing, logging). One child process per turn: the prompt goes to
 * stdin, one JSON envelope per stdout line comes back.
 */
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  type AgentEvent,
  type AdapterCtx,
  defineAdapter,
  type ProbeResult,
  type RunOptions,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { createCtx } from '@dirijen/platform';

/** A line of our CLI's stdout, decoded into Dirijen's event vocabulary. */
function eventFor(line: string): AgentEvent | null {
  // (1) Decode YOUR harness's output format here.
  return { type: 'text.delta', text: line };
}

function buildAdapter(options: AdapterLaunchOptions, ctx: AdapterCtx): AgentAdapter {
  const argv = [options.binary ?? "${binary}", ...(options.extraArgs ?? [])];
  const command = argv[0] as string;

  return defineAdapter({
    id: "${id}",
    name: "${displayName}",
    description: ${JSON.stringify(manifest.description)},
    tier: 'T1',
    capabilities: { streaming: true },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false, persistence: 'none', policyBinding: false, policyIntercept: false },
    onNoAnswer: 'deny',

    async probe(env): Promise<ProbeResult> {
      const child = ctx.spawn(command, ['--version'], { env });
      let out = '';
      // Drain stdout first: awaiting the exit first would destroy the pipe mid-read.
      try {
        for await (const line of ctx.lines(child.stdout)) out += \`\${line}\\n\`;
      } catch {
        // A binary that prints nothing and exits is still installed.
      }
      const code = await child.exited;
      if (code !== 0) return { installed: false, reason: \`\${command} --version exited \${code}\` };
      return {
        installed: true,
        binary: command,
        version: out.trim().split('\\n')[0] ?? 'unknown',
        auth: { state: 'unknown' },
      };
    },

    async *run({ prompt, cwd, signal, env }: RunOptions): AsyncIterable<AgentEvent> {
      // (2) Change the argv and the stdin payload to match YOUR CLI.
      const child = ctx.spawn(command, argv.slice(1), { cwd, signal, env });
      child.write(\`\${prompt}\\n\`);
      try {
        for await (const line of ctx.lines(child.stdout)) {
          if (line.trim() === '') continue;
          const event = eventFor(line);
          if (event !== null) yield event;
        }
        // (3) Map your CLI's exit meaning onto a Dirijen stop reason.
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      } finally {
        child.kill();
      }
    },
  });
}

export function createAdapter(options: AdapterLaunchOptions = {}): AgentAdapter {
  const ctx = options.ctx ?? createCtx();
  return withLaunchEnv(buildAdapter(options, ctx), options.env);
}

export default createAdapter();
`;

const readme = `# ${displayName} — a Dirijen harness

Generated by \`bun run adapter:create\`. Nothing in it is host-specific: the host
discovers \`dirijen.adapter.json\`, imports \`src/index.ts\`, and calls
\`createAdapter()\`.

## Try it

\`\`\`bash
bun run typecheck
bun run adapter:dev            # from the repo root: validates + probes this harness
\`\`\`

## Make it real

1. \`eventFor()\` in \`src/index.ts\` — decode your harness's output into Dirijen events.
2. \`run()\` — the argv and the stdin payload your CLI expects.
3. \`dirijen.adapter.json\` — \`id\`, \`displayName\`, icons, and the settings the UI shows.

## Install it

Once it probes cleanly, install it into a running Dirijen host:

\`\`\`bash
bun run adapter:dev ./adapters/${id}   # validate the manifest and probe the binary
\`\`\`

Then install it from the host UI: **Settings → Harnesses → Install** and paste
this directory path. Installing registers the harness immediately — no restart.

## Docs

- \`packages/protocol/docs/customization/01-wrap-a-cli-in-ts.md\`
- \`packages/protocol/docs/customization/03-attention-in-your-harness.md\`
- \`packages/protocol/docs/customization/04-package-and-share.md\`
`;

const createdManifest = await writeFileIfAbsent(
  join(target, 'dirijen.adapter.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
await writeFileIfAbsent(join(target, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
await writeFileIfAbsent(join(target, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`);
await writeFileIfAbsent(join(target, 'src', 'index.ts'), indexTs);
await writeFileIfAbsent(join(target, 'README.md'), readme);

// Write the neutral marks so this package is self-contained.
for (const variant of ['light', 'dark']) {
  await writeFileIfAbsent(join(target, 'assets', `icon-${variant}.svg`), NEUTRAL_ICONS[variant]);
}

if (createdManifest) {
  const result = await readAdapterManifestResult(target);
  if (
    result.manifest === null ||
    result.manifest.id !== id ||
    result.manifest.contractVersion !== CONTRACT_VERSION
  ) {
    const detail = result.diagnostics.map((diagnostic) => diagnostic.reason ?? diagnostic.kind).join('; ');
    throw new Error(`scaffold produced an invalid adapter manifest${detail ? `: ${detail}` : ''}`);
  }
}

const created = await readdir(target, { recursive: true });
console.log(`created harness '${id}' at ${target}`);
console.log(`  ${created.filter((entry) => !String(entry).includes('node_modules')).length} entries`);
console.log('');
console.log('next:');
console.log(`  1. edit ${relative(process.cwd(), join(target, 'src', 'index.ts'))}`);
console.log('  2. bun run adapter:dev  — validates the manifest and probes the binary');
console.log('  3. install it from Settings → Harnesses');
