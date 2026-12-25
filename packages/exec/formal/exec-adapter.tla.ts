/**
 * MODELED — mirrors the exec adapter builder and one-shot lifecycle in
 * `packages/exec/src/adapters/exec.ts` (`defineExecAdapter`):
 * `validateSpec` + `checkRules` ordering, `selectModel` capability gating,
 * neutral adapter assembly delegated to harness-kit's `assembleAdapter` (tier
 * default T1, metadata/attention/permission modes/effort/models/login/probe and
 * optional hooks), shared `compileRulesForSpec` streamFormat/structured/side-band
 * wiring, staged MCP/output-schema temp files and their `finally` cleanup on
 * success and failure, launch construction, `runExec` forwarding, optional
 * long-lived `openSession` wiring, and passthrough of native
 * session/history/MCP/command/integration hooks. The module imports the
 * platform/harness-kit/protocol runtime whose Node/Effect dependencies TLA-ts
 * cannot load, so the builder and cleanup sequence are abstracted here.
 *
 * State: `scenario` selects one builder/run branch.
 * Bounds: literal scenario enum; at most two staged payloads.
 * No constraints or symmetry reductions.
 * Properties: spec validation runs before rule validation; an invalid rule
 * table prevents adapter construction; model selection is claimed only when
 * `launch.model` exists or `capabilities.selectModel === true`; staging writes
 * MCP JSON only when `mcpConfig.file === 'json'` and servers are present, and
 * output schema JSON only when `outputSchema.file === 'json'` and schema is
 * defined; staged files are removed on normal completion and when staging the
 * second payload, launch building, rule compilation, or `runExec` throws;
 * `run()` compiles rules with `spec.streamFormat ?? 'ndjson'`, structured
 * attention from `spec.attention`, and only present side-band/tool hooks and
 * transport limits; open sessions exist only when `spec.session` is declared
 * and forward the spec's `controlTimeoutMs` and transport kill grace to
 * `openExecSession`; native/hook surfaces are included only when declared;
 * default tier is `T1` and explicit tier is preserved.
 * Exclusions: real `AdapterCtx`/process/FS I/O, `validateSpec` internals
 * (harness-kit model), `assembleAdapter` internals, `checkRules`/`compileRules`
 * decision details (`validate.tla.ts`, `compile-rules.tla.ts`), unified spec
 * wiring internals (`compile-rules.tla.ts`), `buildLaunch` argv details
 * (`launch.tla.ts`), Effect runtime, registration in core.
 *
 * @covers packages/exec/src/adapters/exec.ts
 */
type Scenario =
  | 'spec_invalid_blocks'
  | 'rules_invalid_blocks'
  | 'tier_default_t1'
  | 'tier_explicit_preserved'
  | 'select_model_flag'
  | 'select_model_capability'
  | 'select_model_absent'
  | 'stage_mcm_absent_without_servers'
  | 'stage_mcm_inline_not_staged'
  | 'stage_mcp_and_schema'
  | 'stage_schema_only'
  | 'stage_first_fails_no_cleanup_path'
  | 'stage_second_fails_cleans_first'
  | 'run_success_cleans_staged'
  | 'run_compile_throw_cleans_staged'
  | 'run_exec_throw_cleans_staged'
  | 'run_forwards_options_and_callbacks'
  | 'run_format_default_ndjson'
  | 'run_format_text_from_spec'
  | 'run_structured_from_attention'
  | 'run_sideband_and_tools_forwarded'
  | 'run_transport_and_control_limits'
  | 'open_session_declared'
  | 'open_session_absent'
  | 'hooks_passthrough_declared'
  | 'hooks_passthrough_absent';

let scenario: Scenario = 'spec_invalid_blocks';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface CompiledMirror {
  format: 'ndjson' | 'text';
  structured: boolean;
  commands?: boolean;
  mcp?: boolean;
  usage?: boolean;
  quota?: boolean;
  control?: boolean;
  tools?: boolean;
}

interface StepResult {
  built: boolean;
  cleanupCalls: string[];
  stagedWrites: string[];
  openedSession: boolean;
  runArgs: Record<string, unknown> | null;
  compiled: CompiledMirror | null;
  adapter: Record<string, unknown>;
}

const buildAdapterMirror = (
  config: {
    specValid?: boolean;
    rulesValid?: boolean;
    tier?: string;
    launchModel?: boolean;
    capabilitySelectModel?: boolean;
    mcpFile?: 'json' | 'inline';
    mcpServers?: boolean;
    schemaFile?: 'json' | 'inline';
    schemaDefined?: boolean;
    failStage?: 'none' | 'first' | 'second';
    failCompile?: boolean;
    failRun?: boolean;
    session?: boolean;
    hooks?: boolean;
    streamFormat?: 'ndjson' | 'text';
    attentionStructured?: boolean;
    sideband?: 'all' | 'none';
    controlTimeoutMs?: number;
    killGraceMs?: number;
    lineCleanupTimeoutMs?: number;
  },
  runMode: 'ok' | 'compile_throw' | 'exec_throw' = 'ok',
): StepResult => {
  const out: StepResult = {
    built: false,
    cleanupCalls: [],
    stagedWrites: [],
    openedSession: false,
    runArgs: null,
    compiled: null,
    adapter: {},
  };
  if (config.specValid === false) return out;
  if (config.rulesValid === false) return out;
  out.built = true;
  const stagedPaths: string[] = [];
  try {
    if (config.mcpFile === 'json' && config.mcpServers && config.failStage !== 'first') {
      stagedPaths.push('/tmp/mcp.json');
      out.stagedWrites.push('/tmp/mcp.json');
    }
    if (config.mcpFile === 'json' && config.mcpServers && config.failStage === 'first') {
      throw new Error('mcp stage failed');
    }
    if (config.schemaFile === 'json' && config.schemaDefined && config.failStage !== 'second') {
      stagedPaths.push('/tmp/schema.json');
      out.stagedWrites.push('/tmp/schema.json');
    }
    if (config.schemaFile === 'json' && config.schemaDefined && config.failStage === 'second') {
      throw new Error('schema stage failed');
    }
    if (config.failCompile || runMode === 'compile_throw') throw new Error('compile failed');
    // Mirrors `compileRulesForSpec(spec, turn)` inside `run()`.
    out.compiled = {
      format: config.streamFormat ?? 'ndjson',
      structured: config.attentionStructured === true,
      ...(config.sideband === 'all'
        ? {
            commands: true,
            mcp: true,
            usage: true,
            quota: true,
            control: true,
            tools: true,
          }
        : {}),
    };
    if (config.failRun || runMode === 'exec_throw') throw new Error('run failed');
    out.runArgs = {
      stagedCount: stagedPaths.length,
      mcpStageEnabled: config.mcpFile === 'json' && config.mcpServers === true,
      schemaStageEnabled: config.schemaFile === 'json' && config.schemaDefined === true,
      ...(config.killGraceMs !== undefined ? { killGraceMs: config.killGraceMs } : {}),
    };
  } catch {
    out.runArgs = null;
  } finally {
    for (const path of stagedPaths) out.cleanupCalls.push(path);
  }
  out.adapter = {
    tier: config.tier ?? 'T1',
    selectModel: config.launchModel === true || config.capabilitySelectModel === true,
    hasOpenSession: config.session === true,
    ...(config.session
      ? {
          openSessionOptions: {
            ...(config.controlTimeoutMs !== undefined ? { controlTimeoutMs: config.controlTimeoutMs } : {}),
            ...(config.killGraceMs !== undefined ? { killGraceMs: config.killGraceMs } : {}),
          },
        }
      : {}),
    ...(config.hooks
      ? {
          listNativeSessions: true,
          readNativeHistory: true,
          listMcpServers: true,
          listCommands: true,
          inspectIntegrations: true,
          installIntegration: true,
        }
      : {}),
  };
  out.openedSession = config.session === true;
  return out;
};

export const execAdapterRulesHold = () => {
  if (scenario === 'spec_invalid_blocks') {
    return !buildAdapterMirror({ specValid: false }).built;
  }
  if (scenario === 'rules_invalid_blocks') {
    return !buildAdapterMirror({ rulesValid: false }).built;
  }
  if (scenario === 'tier_default_t1') return buildAdapterMirror({}).adapter['tier'] === 'T1';
  if (scenario === 'tier_explicit_preserved') {
    return buildAdapterMirror({ tier: 'T0' }).adapter['tier'] === 'T0';
  }
  if (scenario === 'select_model_flag') {
    return buildAdapterMirror({ launchModel: true }).adapter['selectModel'] === true;
  }
  if (scenario === 'select_model_capability') {
    return buildAdapterMirror({ capabilitySelectModel: true }).adapter['selectModel'] === true;
  }
  if (scenario === 'select_model_absent') {
    return buildAdapterMirror({}).adapter['selectModel'] === false;
  }
  if (scenario === 'stage_mcm_absent_without_servers') {
    const out = buildAdapterMirror({ mcpFile: 'json', mcpServers: false });
    return out.runArgs?.['stagedCount'] === 0 && out.cleanupCalls.length === 0;
  }
  if (scenario === 'stage_mcm_inline_not_staged') {
    const out = buildAdapterMirror({ mcpFile: 'inline', mcpServers: true });
    return out.runArgs?.['stagedCount'] === 0;
  }
  if (scenario === 'stage_mcp_and_schema') {
    const out = buildAdapterMirror({
      mcpFile: 'json',
      mcpServers: true,
      schemaFile: 'json',
      schemaDefined: true,
    });
    return (
      out.runArgs?.['stagedCount'] === 2 &&
      out.stagedWrites.join(',') === '/tmp/mcp.json,/tmp/schema.json' &&
      out.cleanupCalls.join(',') === '/tmp/mcp.json,/tmp/schema.json'
    );
  }
  if (scenario === 'stage_schema_only') {
    const out = buildAdapterMirror({ schemaFile: 'json', schemaDefined: true });
    return out.runArgs?.['stagedCount'] === 1 && out.cleanupCalls.join(',') === '/tmp/schema.json';
  }
  if (scenario === 'stage_first_fails_no_cleanup_path') {
    const out = buildAdapterMirror({ mcpFile: 'json', mcpServers: true, failStage: 'first' });
    return out.runArgs === null && out.stagedWrites.length === 0 && out.cleanupCalls.length === 0;
  }
  if (scenario === 'stage_second_fails_cleans_first') {
    const out = buildAdapterMirror({
      mcpFile: 'json',
      mcpServers: true,
      schemaFile: 'json',
      schemaDefined: true,
      failStage: 'second',
    });
    return out.runArgs === null && out.cleanupCalls.join(',') === '/tmp/mcp.json';
  }
  if (scenario === 'run_success_cleans_staged') {
    const out = buildAdapterMirror({ mcpFile: 'json', mcpServers: true }, 'ok');
    return out.runArgs !== null && out.cleanupCalls.join(',') === '/tmp/mcp.json';
  }
  if (scenario === 'run_compile_throw_cleans_staged') {
    const out = buildAdapterMirror({ mcpFile: 'json', mcpServers: true }, 'compile_throw');
    return out.runArgs === null && out.cleanupCalls.join(',') === '/tmp/mcp.json';
  }
  if (scenario === 'run_exec_throw_cleans_staged') {
    const out = buildAdapterMirror({ schemaFile: 'json', schemaDefined: true }, 'exec_throw');
    return out.runArgs === null && out.cleanupCalls.join(',') === '/tmp/schema.json';
  }
  if (scenario === 'run_forwards_options_and_callbacks') {
    const out = buildAdapterMirror({
      mcpFile: 'json',
      mcpServers: true,
      schemaFile: 'json',
      schemaDefined: true,
    });
    return (
      out.runArgs?.['mcpStageEnabled'] === true &&
      out.runArgs?.['schemaStageEnabled'] === true &&
      out.cleanupCalls.length === 2
    );
  }
  if (scenario === 'run_format_default_ndjson') {
    const out = buildAdapterMirror({});
    return out.compiled !== null && out.compiled.format === 'ndjson' && out.compiled.structured === false;
  }
  if (scenario === 'run_format_text_from_spec') {
    const out = buildAdapterMirror({ streamFormat: 'text' });
    return out.compiled !== null && out.compiled.format === 'text';
  }
  if (scenario === 'run_structured_from_attention') {
    const out = buildAdapterMirror({ attentionStructured: true });
    return out.compiled !== null && out.compiled.structured === true;
  }
  if (scenario === 'run_sideband_and_tools_forwarded') {
    const all = buildAdapterMirror({ sideband: 'all' }).compiled;
    const none = buildAdapterMirror({ sideband: 'none' }).compiled;
    return (
      all !== null &&
      none !== null &&
      all.commands === true &&
      all.mcp === true &&
      all.usage === true &&
      all.quota === true &&
      all.control === true &&
      all.tools === true &&
      !('commands' in none) &&
      !('mcp' in none) &&
      !('usage' in none) &&
      !('quota' in none) &&
      !('control' in none) &&
      !('tools' in none)
    );
  }
  if (scenario === 'run_transport_and_control_limits') {
    const out = buildAdapterMirror({
      session: true,
      controlTimeoutMs: 25,
      killGraceMs: 4321,
      lineCleanupTimeoutMs: 15,
    });
    const options = out.adapter['openSessionOptions'] as Record<string, unknown> | undefined;
    return (
      out.runArgs?.['killGraceMs'] === 4321 &&
      options?.['controlTimeoutMs'] === 25 &&
      options?.['killGraceMs'] === 4321
    );
  }
  if (scenario === 'open_session_declared') {
    const out = buildAdapterMirror({ session: true });
    return out.adapter['hasOpenSession'] === true && out.openedSession;
  }
  if (scenario === 'open_session_absent') {
    const out = buildAdapterMirror({});
    return out.adapter['hasOpenSession'] === false && !out.openedSession;
  }
  if (scenario === 'hooks_passthrough_declared') {
    const a = buildAdapterMirror({ hooks: true }).adapter;
    return (
      a['listNativeSessions'] === true &&
      a['readNativeHistory'] === true &&
      a['listMcpServers'] === true &&
      a['listCommands'] === true &&
      a['inspectIntegrations'] === true &&
      a['installIntegration'] === true
    );
  }
  const a = buildAdapterMirror({}).adapter;
  return !('listNativeSessions' in a) && !('installIntegration' in a) && !('readNativeHistory' in a);
};
