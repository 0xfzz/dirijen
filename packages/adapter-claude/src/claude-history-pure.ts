/**
 * Pure Claude transcript folding and artifact/native-id guards.
 *
 * Kept free of filesystem/exec imports so the rules can be exercised directly by
 * `formal/transcript.tla.ts`; `claude-history.ts` re-exports and delegates here.
 */
import type { Message } from '@dirijen/protocol/adapter';
import { parseClaudeTranscript } from './claude-transcript-pure.ts';

export function foldTranscript(text: string, sessionId: string): Message[] {
  return parseClaudeTranscript(text, sessionId).messages;
}

/** The id becomes a file name, so anything that could escape the folder is refused. */
export function isSafeClaudeNativeId(nativeId: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(nativeId);
}

/** Only artifact ids emitted by the transcript parser may be written to disk. */
export function isSafeClaudeArtifactId(id: string): boolean {
  return /^artifact_[0-9a-f]+\.[A-Za-z0-9]+$/.test(id);
}
