/** Synthetic probe: a crashing hook that declares `onError: 'skip'`, so prompts still flow. */
export function onStart(ctx) {
  ctx.hooks.use(
    'agent.beforePrompt',
    async () => {
      throw new Error('probe policy crashed');
    },
    { id: 'probe-gate-skip:prompt', onError: 'skip' },
  );
}

export default { onStart };
