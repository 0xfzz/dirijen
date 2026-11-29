/**
 * The HTTP + SSE capability, in the **adapter layer**.
 *
 * Some harnesses expose their interactive surface as a local HTTP server rather
 * than a stdio protocol: you start the process, it prints a port, and the whole
 * turn — tokens, tool calls, and the ask/answer exchange — travels as JSON over
 * HTTP and Server-Sent Events.
 *
 * That protocol is **vendor-specific**, so it does NOT live in `core/`. Core's
 * job is the agreed vocabulary (`contract/`) plus the four unifications; a
 * transport for one harness's private server belongs next to that harness's
 * adapter. This module is the reusable half of it — the part that is not
 * vendor-specific — kept here so a second server-based adapter does not copy it.
 *
 * Two methods, not a general client: `post` is the whole write side (create a
 * session, send a prompt, answer a request) and `sse` is the read side, because
 * these servers stream their turn rather than exposing a poll.
 */

export interface HttpReply {
  /** The status IS the answer: a non-2xx is returned, never thrown. */
  status: number;
  text: string;
}

export interface ServerHttp {
  /** POST a JSON body. Never rejects on a non-2xx — the caller reads `status`. */
  post(url: string, body: unknown, signal?: AbortSignal): Promise<HttpReply>;
  /**
   * GET a `text/event-stream`, yielding each `data:` payload as it arrives.
   *
   * Yields the RAW payload: parsing it is the caller's business, which keeps this
   * a pure frame reader and makes a deterministic fake a few lines.
   */
  sse(url: string, signal?: AbortSignal): AsyncIterable<string>;
}

/** The real one. Injectable so a test can drive the transport with no socket. */
export function createServerHttp(impl: typeof fetch = fetch): ServerHttp {
  return {
    post: (url, body, signal) => postJson(impl, url, body, signal),
    sse: (url, signal) => streamEvents(impl, url, signal),
  };
}

async function postJson(
  impl: typeof fetch,
  url: string,
  body: unknown,
  signal: AbortSignal | undefined,
): Promise<HttpReply> {
  const res = await impl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
    ...(signal ? { signal } : {}),
  });
  return { status: res.status, text: await res.text() };
}

async function* streamEvents(impl: typeof fetch, url: string, signal?: AbortSignal): AsyncIterable<string> {
  const res = await impl(url, {
    headers: { accept: 'text/event-stream' },
    ...(signal ? { signal } : {}),
  });
  if (!res.body) throw new Error(`no event stream at ${url} (status ${res.status})`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        // An SSE frame is `field: value`. Only `data:` carries our payload, and a
        // keep-alive comment (`: ping`) is not one.
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload) yield payload;
      }
    }
  } finally {
    // The consumer stops when the turn ends; release the socket.
    await reader.cancel().catch(() => undefined);
  }
}
