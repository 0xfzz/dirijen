/**
 * Normalized native transcript parser for the wrapper's own JSONL log.
 *
 * Implements the reference view-oriented compiler's lex/merge/normalize
 * semantics in TypeScript: junk records are discarded, split assistant chunks
 * merge by message id, tool results attach to their calls, tool input/output
 * text is sanitized, compact summaries become non-searchable markers, and
 * base64 media is collected as stable artifact ids instead of inline blobs.
 */

export {
  type ClaudeArtifact,
  type ParsedClaudeTranscript,
  parseClaudeTranscript,
  sanitizeClaudeText,
} from './claude-transcript-pure.ts';
