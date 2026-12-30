/** Synthetic probe: policy through `agent.beforePrompt` / `agent.beforeLaunch`. */
export function onStart(ctx) {
  ctx.hooks.use(
    'agent.beforePrompt',
    async (payload, next) => {
      if (payload.text.includes('blocked-word')) return { cancel: true, reason: 'probe policy' };
      if (payload.text.includes('please-rewrite')) return next({ ...payload, text: 'rewritten by probe' });
      return next();
    },
    { id: 'probe-gate:prompt' },
  );
  ctx.hooks.use(
    'agent.beforeLaunch',
    async (payload, next) =>
      payload.cwd.includes('forbidden') ? { cancel: true, reason: 'probe cwd' } : next(),
    { id: 'probe-gate:launch' },
  );
}

export default { onStart };
