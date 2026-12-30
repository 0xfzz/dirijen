/**
 * Server entry: authenticated routes for the dialog. No agent tool, hook, or
 * timer is registered, so creating a pull request needs a user's request.
 */

import {
  createPluginApp,
  HttpError,
  mountPluginRoutes,
  type PluginServerContext,
  parseJsonBody,
  v,
} from '@dirijen/web-sdk/server';
import { createCommandRunner } from './command.ts';
import { createPullRequestService } from './service.ts';
import { PLUGIN_ID, PULL_REQUEST_LIMITS } from './shared.ts';

const text = (max: number) => v.pipe(v.string(), v.maxLength(max));

const submissionSchema = v.object({
  repository: text(600),
  base: text(PULL_REQUEST_LIMITS.refChars),
  head: text(600),
  headSha: text(64),
  title: text(PULL_REQUEST_LIMITS.titleChars),
  body: text(PULL_REQUEST_LIMITS.bodyChars),
});

export function onStart(ctx: PluginServerContext): void {
  if (ctx.host === undefined) throw new Error('the pull-request plugin needs the host process port');
  const service = createPullRequestService(createCommandRunner(ctx.host));
  const cwdOf = async (id: string): Promise<string> => (await ctx.wire.dirijen.sessions.get(id)).cwd;
  const app = createPluginApp();

  app.get('/sessions/:id/draft', async (c) => c.json(await service.draft(await cwdOf(c.req.param('id')))));

  app.get('/sessions/:id/checks', async (c) => c.json(await service.checks(await cwdOf(c.req.param('id')))));

  app.post('/sessions/:id/pull-requests', async (c) => {
    // A cross-site form cannot send this content type without a preflight.
    if (!c.req.header('content-type')?.startsWith('application/json')) {
      throw new HttpError(415, 'INVALID_BODY', 'application/json is required');
    }
    const submission = await parseJsonBody(c, submissionSchema);
    return c.json(await service.create(await cwdOf(c.req.param('id')), submission));
  });

  mountPluginRoutes(ctx, PLUGIN_ID, app);
}

export default { onStart };
