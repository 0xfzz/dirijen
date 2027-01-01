/**
 * The component library Dirijen draws OpenUI blocks with: OpenUI's own general
 * library plus its chat-only blocks. The renderer, the parser, and the agent
 * skill are all built from this one definition, so they cannot drift apart.
 */

import { type ComponentGroup, createLibrary, type PromptOptions } from '@openuidev/react-lang';
import { openuiChatLibrary, openuiLibrary } from '@openuidev/react-ui/genui-lib';

/** Follow-up suggestions and foldable sections only ship in the chat library. */
const CHAT_ONLY = ['FollowUpBlock', 'FollowUpItem', 'SectionBlock', 'SectionItem'] as const;

/**
 * Components left out because they cannot work here: remote images are blocked
 * by the content security policy, the icon pack is not bundled, and code
 * belongs in Markdown.
 */
export const OPENUI_UNAVAILABLE_COMPONENTS: readonly string[] = [
  'Image',
  'ImageBlock',
  'ImageGallery',
  'ImageText',
  'ImageTextLarge',
  'Icon',
  'IconText',
  'IconButton',
  'SnippetCardBlock',
  'SnippetCardItem',
  'VisualCardBlock',
  'VisualCardItem',
  'CodeBlock',
];

const unavailable = new Set(OPENUI_UNAVAILABLE_COMPONENTS);
const components = [
  ...Object.values(openuiLibrary.components),
  ...CHAT_ONLY.flatMap((name) => openuiChatLibrary.components[name] ?? []),
].filter((component) => !unavailable.has(component.name));

/** Notes about a missing component, or about data queries, which are switched off. */
const mentionsUnavailable = (text: string): boolean =>
  [...OPENUI_UNAVAILABLE_COMPONENTS, 'Query'].some((name) => new RegExp(`\\b${name}\\b`).test(text));

const componentGroups: ComponentGroup[] = [
  ...(openuiLibrary.componentGroups ?? []),
  { name: 'Chat', components: [...CHAT_ONLY] },
].map((group) => ({
  ...group,
  components: group.components.filter((name) => !unavailable.has(name)),
  ...(group.notes === undefined ? {} : { notes: group.notes.filter((note) => !mentionsUnavailable(note)) }),
}));

export const dirijenOpenUiLibrary = createLibrary({ root: 'Stack', components, componentGroups });

export const OPENUI_COMPONENT_NAMES: readonly string[] = Object.keys(dirijenOpenUiLibrary.components);

const PROMPT_OPTIONS: PromptOptions = {
  preamble:
    'Dirijen draws `openui` (or `openui-lang`) fenced blocks inline in your reply, without a frame. Write normal Markdown around them.',
  inlineMode: true,
  toolCalls: false,
  bindings: true,
  builtinFunctions: true,
  examples: [
    [
      'Example: a trend chart, the usual answer to "show me the graph".',
      '',
      '```openui',
      'root = Stack([chart])',
      'chart = LineChart(months, [close])',
      'months = ["Jan", "Feb", "Mar", "Apr"]',
      'close = Series("Close", [8329.61, 8235.49, 7048.22, 6956.8])',
      '```',
    ].join('\n'),
    [
      'Example: a table with follow-up suggestions.',
      '',
      '```openui',
      'root = Stack([table, next])',
      'table = Table([Col("Check", names), Col("Failures", counts, "number")])',
      'names = ["lint", "types"]',
      'counts = [1, 0]',
      'next = FollowUpBlock([fix])',
      'fix = FollowUpItem("Fix the failing lint check")',
      '```',
    ].join('\n'),
  ],
};

/**
 * Where OpenUI's prompt and this app differ. It repeats the full list of allowed
 * children on every container, and its inline mode asks for partial blocks on a
 * change, but here every block is drawn on its own.
 */
const PROMPT_EDITS: ReadonlyArray<readonly [RegExp, string]> = [
  [/## Inline Mode[\s\S]*?(?=## Important Rules)/, ''],
  [/\(TextContent \| [^()]*\)/g, 'Component'],
  [
    /(## Component Signatures\n\n)/,
    '$1`Component` means any content, chart, table, form, tabs or card-block component below.\n',
  ],
  [/\(IconText, ImageText or Text\)/g, '(Text)'],
  [/ or (?:an )?Image\b/g, ''],
  [/ \| Image\b(?![(\w])/g, ''],
  ...OPENUI_UNAVAILABLE_COMPONENTS.filter((name) => name !== 'Icon').map(
    (name) => [new RegExp(` \\| ${name}\\b(?![(\\w])|\\b${name} \\| `, 'g'), ''] as const,
  ),
];

/** OpenUI's own system prompt for this library, trimmed to what this app draws. */
export function buildOpenUiPrompt(): string {
  return PROMPT_EDITS.reduce(
    (prompt, [pattern, replacement]) => prompt.replace(pattern, replacement),
    dirijenOpenUiLibrary.prompt(PROMPT_OPTIONS),
  );
}
