/** Registered tool without a manifest agent block: Auto must refuse this plugin. */
export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'ping',
      description: 'Return a synthetic pong.',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    () => ({ pong: true }),
  );
}

export function onStop() {}
