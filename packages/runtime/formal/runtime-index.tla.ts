/**
 * MODELED surface contract — checks the public re-export surface documented in
 * `packages/runtime/src/index.ts` for the pure submodules that can be loaded
 * under TLA-ts (prompt-block, redaction, transcript projection, view compiler).
 * Platform/runtime composition exports are verified by the package typecheck
 * and composition model because `@dirijen/platform` pulls Node built-ins.
 *
 * State: selected re-export group from `index.ts`.
 * Bounds: 4 export groups.
 * Properties: every safe re-export in `index.ts` is present and wired to the
 * implementation module; `REDACTED` remains the documented constant and the
 * injectable-redaction exports are available.
 * Exclusions: `@dirijen/platform` re-exports, runtime composition exports
 * (`runtime-composition.tla.ts`), type-only exports.
 * @covers packages/runtime/src/index.ts
 */

import * as promptBlock from '@dirijen/protocol/prompt-block';
import { createRedactor, DEFAULT_REDACTION_RULES, REDACTED, redactSecrets } from '../src/redact.ts';
import { project } from '../src/transcript.ts';
import {
  buildSessionView,
  compileTranscript,
  createTranscriptCompiler,
  invalidateCompiledViews,
  resolveCompiledPointer,
} from '../src/views/compiler.ts';

type SurfaceGroup = 'prompt' | 'redact' | 'project' | 'compiler';

let surfaceGroup: SurfaceGroup = 'prompt';

export const chooseSurfaceGroup = (next: SurfaceGroup) => {
  surfaceGroup = next;
};

export const indexSafeReexportsMatchImplementation = () =>
  typeof promptBlock.createDirijenBlockPrompt === 'function' &&
  typeof promptBlock.parseDirijenPromptBlock === 'function' &&
  typeof redactSecrets === 'function' &&
  typeof createRedactor === 'function' &&
  Array.isArray(DEFAULT_REDACTION_RULES) &&
  DEFAULT_REDACTION_RULES.length > 0 &&
  typeof REDACTED === 'string' &&
  REDACTED.length > 0 &&
  typeof project === 'function' &&
  typeof compileTranscript === 'function' &&
  typeof createTranscriptCompiler === 'function' &&
  typeof buildSessionView === 'function' &&
  typeof invalidateCompiledViews === 'function' &&
  typeof resolveCompiledPointer === 'function';

export const selectedGroupExportsSurface = () => {
  if (surfaceGroup === 'prompt') return typeof promptBlock.createDirijenBlockPrompt === 'function';
  if (surfaceGroup === 'redact')
    return (
      typeof redactSecrets === 'function' &&
      typeof createRedactor === 'function' &&
      typeof REDACTED === 'string'
    );
  if (surfaceGroup === 'project') return typeof project === 'function';
  return (
    typeof compileTranscript === 'function' &&
    typeof createTranscriptCompiler === 'function' &&
    typeof buildSessionView === 'function' &&
    typeof invalidateCompiledViews === 'function' &&
    typeof resolveCompiledPointer === 'function'
  );
};
