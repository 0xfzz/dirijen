/** Synthetic probe: a policy hook that throws. The default is fail closed. */
export function onStart(ctx) {
  ctx.hooks.use(
    'agent.beforePrompt',
    async () => {
      throw new Error('probe policy crashed');
    },
    { id: 'probe-gate-throws:prompt' },
  );
}

export default { onStart };
