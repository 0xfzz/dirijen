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
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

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

const argv = process.argv.slice(2);
const dirIndex = argv.indexOf('--dir');
const explicitDir = dirIndex >= 0 ? argv[dirIndex + 1] : undefined;
const nameArgs = argv.filter((_arg, index) => index !== dirIndex && index !== dirIndex + 1);

const rawName = nameArgs.join(' ').trim() || 'my-harness';
const id =
  rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-harness';
const displayName = rawName.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const target = explicitDir === undefined ? resolve(process.cwd(), 'adapters', id) : resolve(explicitDir);
const binary = id;

const manifest = {
  id,
  displayName,
  description: `${displayName} for Dirijen.`,
  contractVersion: 2,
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
  version: '0.1.0',
  private: true,
  type: 'module',
  description: manifest.description,
  exports: { '.': './src/index.ts' },
  files: ['assets', 'dirijen.adapter.json', 'src'],
  peerDependencies: { '@dirijen/protocol': '^0.1.0', '@dirijen/platform': '^0.1.0' },
  engines: { node: '>=22.18' },
};

// Mirrors the host's own compiler settings, so a scaffolded harness typechecks
// against `@dirijen/protocol`'s source the same way the shipped wrappers do.
const tsconfig = {
  compilerOptions: {
    target: 'ES2023',
    lib: ['ES2023'],
    module: 'nodenext',
    moduleResolution: 'nodenext',
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
    erasableSyntaxOnly: true,
    isolatedModules: true,
    noEmit: true,
    strict: true,
    noUncheckedIndexedAccess: true,
    noImplicitOverride: true,
    noFallthroughCasesInSwitch: true,
    skipLibCheck: true,
    types: ['node'],
  },
  include: ['src/**/*.ts'],
};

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

async function writeIfAbsent(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  try {
    await readFile(path);
    return false;
  } catch {
    await writeFile(path, contents);
    return true;
  }
}

await writeIfAbsent(join(target, 'dirijen.adapter.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await writeIfAbsent(join(target, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
await writeIfAbsent(join(target, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`);
await writeIfAbsent(join(target, 'src', 'index.ts'), indexTs);
await writeIfAbsent(join(target, 'README.md'), readme);

// Write the neutral marks so this package is self-contained.
for (const variant of ['light', 'dark']) {
  await writeIfAbsent(join(target, 'assets', `icon-${variant}.svg`), NEUTRAL_ICONS[variant]);
}

const created = await readdir(target, { recursive: true });
console.log(`created harness '${id}' at ${target}`);
console.log(`  ${created.filter((entry) => !String(entry).includes('node_modules')).length} entries`);
console.log('');
console.log('next:');
console.log(`  1. edit ${relative(process.cwd(), join(target, 'src', 'index.ts'))}`);
console.log('  2. bun run adapter:dev  — validates the manifest and probes the binary');
console.log('  3. install it from Settings → Harnesses');
