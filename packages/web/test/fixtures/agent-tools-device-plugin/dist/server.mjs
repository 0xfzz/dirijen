/**
 * Synthetic `example-home-camera` fixture plugin for agent-tool discovery and
 * execution tests. All names and identifiers are synthetic; no real device,
 * vendor, endpoint, or credential is referenced.
 *
 * State lives in the plugin KV scopes exposed by `ctx.state`:
 * - global: `pausedUntil` (epoch ms or absent)
 * - session: `actionCount` / `lastTool`
 * Live module-level state records activation and the last in-process action.
 */
const DEFAULT_PAUSE_MINUTES = 60;

let live = {
  starts: 0,
  lastTool: null,
};

export function onStart(ctx) {
  live = { starts: live.starts + 1, lastTool: null };

  ctx.agentTools.registerGuide(
    [
      '# Example Home Camera',
      '',
      'Synthetic home-camera control guide for `example-home-camera`.',
      '',
      'Available tools:',
      '- `status` (read-only): report paused/active state, live fixture metadata, and session activity.',
      '- `pause({ minutes? })`: pause for 1-1440 minutes (default 60).',
      '- `resume`: resume immediately.',
      '',
      'Use `plugin_guide({ plugin: "example-home-camera" })` for schemas and `plugin_execute` to call a tool.',
      'The global scope stores the synthetic `pausedUntil` value; each session keeps its own `actionCount` and `lastTool`.',
    ].join('\n'),
    {
      title: 'Example Home Camera Guide',
      summary: 'Discover and control the synthetic example home camera (status/pause/resume).',
      description: 'Synthetic camera fixture for agent tool discovery tests.',
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'status',
      description: 'Read the synthetic home camera paused/active state and session activity.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    async (_args, call) => {
      const pausedUntilRaw = call.state.global.get('pausedUntil');
      const pausedUntil = typeof pausedUntilRaw === 'number' ? pausedUntilRaw : null;
      const paused = pausedUntil !== null && pausedUntil > Date.now();
      return {
        state: paused ? 'paused' : 'active',
        pausedUntil: paused ? pausedUntil : null,
        liveStarts: live.starts,
        lastLiveAction: live.lastTool,
        settings: call.settings,
        session: {
          actionCount: Number(call.state.session.get('actionCount') ?? 0),
          lastTool: call.state.session.get('lastTool') ?? null,
        },
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'pause',
      description: 'Pause the synthetic home camera for a bounded number of minutes.',
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          minutes: {
            type: 'integer',
            minimum: 1,
            maximum: 1440,
            default: DEFAULT_PAUSE_MINUTES,
            description: 'Pause duration in minutes (1-1440, default 60).',
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      const minutes = typeof args.minutes === 'number' ? args.minutes : DEFAULT_PAUSE_MINUTES;
      const pausedUntil = Date.now() + minutes * 60_000;
      call.state.global.set('pausedUntil', pausedUntil);
      const actionCount = Number(call.state.session.get('actionCount') ?? 0) + 1;
      call.state.session.set('actionCount', actionCount);
      call.state.session.set('lastTool', 'pause');
      live.lastTool = 'pause';
      call.log.info('fixture camera paused', { minutes });
      return {
        ok: true,
        state: 'paused',
        pausedUntil,
        minutes,
        sessionActionCount: actionCount,
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'resume',
      description: 'Resume the synthetic home camera immediately.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    async (_args, call) => {
      const pausedUntil = call.state.global.get('pausedUntil');
      call.state.global.delete('pausedUntil');
      const actionCount = Number(call.state.session.get('actionCount') ?? 0) + 1;
      call.state.session.set('actionCount', actionCount);
      call.state.session.set('lastTool', 'resume');
      live.lastTool = 'resume';
      call.log.info('fixture camera resumed');
      return {
        ok: true,
        state: 'active',
        pausedUntil: null,
        previouslyPausedUntil: typeof pausedUntil === 'number' ? pausedUntil : null,
        sessionActionCount: actionCount,
      };
    },
  );
}

export function onStop() {}
