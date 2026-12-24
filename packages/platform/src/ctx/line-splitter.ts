/**
 * Pure line framing for streamed text chunks (`\n`, `\r\n`, or `\r`).
 *
 * `lines()` in `ctx/env.ts` owns byte decoding; this seam owns the buffer,
 * CRLF handling across chunk boundaries, and the trailing unterminated line,
 * so the framing rules are directly testable without host decoders.
 */
export class LineSplitter {
  private buffer = '';
  private skipLeadingLf = false;

  /** Push one decoded text chunk and return every complete line it terminates. */
  push(text: string): string[] {
    const out: string[] = [];
    if (!text) return out;
    let start = 0;
    if (this.skipLeadingLf) {
      this.skipLeadingLf = false;
      if (text[0] === '\n') start = 1;
    }
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\n' || ch === '\r') {
        out.push(this.buffer + text.slice(start, i));
        this.buffer = '';
        if (ch === '\r') {
          if (i + 1 < text.length) {
            if (text[i + 1] === '\n') i += 1;
          } else {
            this.skipLeadingLf = true;
          }
        }
        start = i + 1;
      }
    }
    if (start < text.length) {
      this.buffer += text.slice(start);
    }
    return out;
  }

  /** Flush an unterminated trailing line, if any, after the stream ends. */
  flush(): string[] {
    if (this.buffer.length === 0) return [];
    const line = this.buffer;
    this.buffer = '';
    return [line];
  }
}
