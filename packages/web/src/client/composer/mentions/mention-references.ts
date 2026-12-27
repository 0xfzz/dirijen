import {
  buildPluginMentionReference,
  buildRecipeMentionReference,
  type CoordinationRecipeDto,
  type PluginAgentToolPluginDto,
  type PluginMentionMode,
  type PluginMentionScope,
  type PromptReference,
} from '@dirijen/web-sdk';
import { findInlineMentionTokens } from '../mention/grammar.ts';

/** Build a plugin mention reference from the `+` picker's selected tools/scope/mode. */
export function buildPluginPickerReference(
  plugin: Pick<PluginAgentToolPluginDto, 'id' | 'displayName' | 'toolNames'>,
  options: {
    readonly scope: PluginMentionScope;
    readonly mode: PluginMentionMode;
    readonly tools?: readonly string[];
  },
): PromptReference | null {
  return buildPluginMentionReference({
    id: plugin.id,
    name: plugin.displayName.trim() || plugin.id,
    scope: options.scope,
    mode: options.mode,
    tools: options.tools ?? plugin.toolNames,
  });
}

/** Build a recipe mention reference from the `+` picker's selected recipe. */
export function buildRecipePickerReference(recipe: CoordinationRecipeDto): PromptReference | null {
  return buildRecipeMentionReference({
    id: recipe.id,
    name: recipe.name,
    source: recipe.source,
    version: recipe.version,
    phases: recipe.phases,
    digest: recipe.skillDigest,
    viewerKind: recipe.viewerKind,
  });
}

function inlineMentionReference(prefix: 'plugin' | 'recipe', id: string): PromptReference | null {
  if (prefix === 'plugin') {
    return buildPluginMentionReference({ id, name: id, scope: 'turn', mode: 'read-write', tools: [] });
  }
  return buildRecipeMentionReference({ id, name: id });
}

function mentionIdentity(reference: PromptReference): string | undefined {
  if (reference.kind === 'plugin') {
    const raw =
      typeof reference.data?.['pluginId'] === 'string' ? reference.data['pluginId'] : reference.path;
    return raw.trim() === '' ? undefined : `plugin:${raw.trim()}`;
  }
  if (reference.kind === 'recipe') {
    const raw =
      typeof reference.data?.['recipeId'] === 'string' ? reference.data['recipeId'] : reference.path;
    return raw.trim() === '' ? undefined : `recipe:${raw.trim()}`;
  }
  return undefined;
}

/**
 * Promote inline-typed `@plugin:<id>` / `@recipe:<id>` tokens into explicit
 * composer references so the server validates them like picker-created chips.
 */
export function withInlineMentionReferences(
  text: string,
  references: readonly PromptReference[],
): PromptReference[] {
  const seen = new Set<string>();
  for (const reference of references) {
    const identity = mentionIdentity(reference);
    if (identity !== undefined) seen.add(identity);
  }
  const extra: PromptReference[] = [];
  for (const token of findInlineMentionTokens(text)) {
    const identity = `${token.prefix}:${token.id}`;
    if (seen.has(identity)) continue;
    const reference = inlineMentionReference(token.prefix, token.id);
    if (reference === null) continue;
    seen.add(identity);
    extra.push(reference);
  }
  return extra.length > 0 ? [...references, ...extra] : [...references];
}
