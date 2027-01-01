/** One highlighted code line, as the built-in `renderCodeLine` enhancer draws it. */
import { tokenizeCodeLine } from '../transcript/code-highlight.tsx';

export function HighlightedLine({ line, language }: { readonly line: string; readonly language: string }) {
  return tokenizeCodeLine(line, language);
}
