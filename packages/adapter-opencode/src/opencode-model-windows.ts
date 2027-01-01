/**
 * OpenCode model window sizes. `opencode models` prints ids only; the server's
 * model API has every configured model's limit, custom providers included.
 */
import { captureProcess, num, obj, str } from '@dirijen/harness-kit';
import { type AdapterCtx, parseJson } from '@dirijen/protocol/adapter';

const ARGS = ['api', 'get', '/api/model'] as const;
const TIMEOUT_MS = 30_000;
/** A few thousand models, under 1 KB each. */
const MAX_CHARS = 16 * 1_048_576;

export function parseOpencodeModelWindows(raw: unknown): Map<string, number> {
  const windows = new Map<string, number>();
  const models = obj(raw)?.['data'];
  for (const item of Array.isArray(models) ? models : []) {
    const row = obj(item);
    const provider = str(row?.['providerID']);
    const id = str(row?.['id']);
    const size = num(obj(row?.['limit'])?.['context']);
    if (provider !== undefined && id !== undefined && size !== undefined && size > 0) {
      windows.set(`${provider}/${id}`, size);
    }
  }
  return windows;
}

/** Empty when this OpenCode has no `api` command or no server answers. */
export async function readOpencodeModelWindows(
  ctx: AdapterCtx,
  binary: string,
  env?: Record<string, string>,
): Promise<Map<string, number>> {
  const result = await captureProcess(ctx, {
    argv: [(await ctx.which(binary)) ?? binary, ...ARGS],
    ...(env === undefined ? {} : { env }),
    timeoutMs: TIMEOUT_MS,
    maxChars: MAX_CHARS,
    captureStderr: false,
    label: 'opencode models',
  });
  return parseOpencodeModelWindows(parseJson(result.stdout));
}
