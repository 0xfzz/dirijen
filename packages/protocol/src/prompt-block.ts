/**
 * Shared builder for Dirijen's injected prompt blocks.
 *
 * Every outbound prompt decoration follows one XML-like shape:
 *
 *   <dirijen_{slug} attribute="value">
 *     <custom_tag attribute="value">body</custom_tag>
 *   </dirijen_{slug}>
 *
 * The returned model is structured (attributes, children, parent links), so the
 * same block can be rendered into a prompt string or inspected by a UI preview
 * instead of being hand-concatenated as raw markup.
 */

export type DirijenBlockAttributeValue = string | number | boolean | null | undefined;

export type DirijenBlockAttributes = Readonly<Record<string, DirijenBlockAttributeValue>>;

export interface DirijenBlockPromptOptions {
  readonly attributes?: DirijenBlockAttributes | undefined;
  /** Convenience for the common `note="..."` attribute. */
  readonly note?: string | undefined;
  /** Optional indentation applied to each rendered child line. Defaults to none. */
  readonly indent?: string | undefined;
}

export interface DirijenCustomBlockOptions {
  readonly attributes?: DirijenBlockAttributes | undefined;
  /** Omit for a self-closing tag; provide a string for `<tag>body</tag>`. */
  readonly body?: string | undefined;
}

export interface DirijenPromptBlockData {
  readonly kind: 'block';
  readonly slug: string;
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly DirijenCustomBlockData[];
}

export interface DirijenCustomBlockData {
  readonly kind: 'custom';
  readonly tag: string;
  readonly parentTag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
}

export interface DirijenCustomBlock {
  readonly kind: 'custom';
  /** The parent block created by `createDirijenBlockPrompt`. */
  readonly parent: DirijenBlockPrompt;
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
  /** Render this tag and its body. */
  render(): string;
  /** String coercion yields the same prompt markup as {@link render}. */
  toString(): string;
  /** JSON-safe view without the circular parent reference. */
  toJSON(): DirijenCustomBlockData;
}

export interface DirijenBlockPrompt {
  readonly kind: 'block';
  readonly slug: string;
  /** Full outer tag name, always `dirijen_<slug>`. */
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly DirijenCustomBlock[];
  /** Ergonomic alias for `createDirijenCustomBlock(block, ...)`. */
  custom(tag: string, options?: DirijenCustomBlockOptions): DirijenCustomBlock;
  /** Attach a child created by `createDirijenCustomBlock`; validates the parent link. */
  append(child: DirijenCustomBlock): DirijenCustomBlock;
  render(): string;
  toString(): string;
  toJSON(): DirijenPromptBlockData;
}

const TAG_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;

function escapeAttribute(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeAttributes(
  attributes: DirijenBlockAttributes | undefined,
): Readonly<Record<string, string>> {
  if (attributes === undefined) return {};
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    const text = typeof value === 'string' ? value.trim() : String(value);
    if (text === '') continue;
    normalized[key] = text;
  }
  return normalized;
}

function renderAttributes(attributes: Readonly<Record<string, string>>): string {
  return Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join('');
}

function normalizeTagName(tag: string): string {
  const normalized = tag.trim();
  if (!TAG_PATTERN.test(normalized)) {
    throw new Error(`createDirijenCustomBlock: invalid tag name ${JSON.stringify(tag)}`);
  }
  return normalized;
}

function normalizeSlug(slug: string): { slug: string; tag: string } {
  const trimmed = slug.trim();
  const bare = trimmed.startsWith('dirijen_') ? trimmed.slice('dirijen_'.length) : trimmed;
  if (!SLUG_PATTERN.test(bare)) {
    throw new Error(`createDirijenBlockPrompt: invalid block slug ${JSON.stringify(slug)}`);
  }
  return { slug: bare, tag: `dirijen_${bare}` };
}

/**
 * Start a `<dirijen_{slug}>` prompt block. Add children with
 * `createDirijenCustomBlock(parent, tag, options)` (or `parent.custom(...)`).
 */
export function createDirijenBlockPrompt(
  slug: string,
  options: DirijenBlockPromptOptions = {},
): DirijenBlockPrompt {
  const { slug: normalizedSlug, tag } = normalizeSlug(slug);
  const attributes = normalizeAttributes({
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(options.attributes ?? {}),
  });
  const children: DirijenCustomBlock[] = [];
  const indent = options.indent ?? '';
  const render = (): string => {
    const attrs = renderAttributes(attributes);
    if (children.length === 0) return `<${tag}${attrs} />`;
    const rendered = children.map((child) => child.render());
    const body =
      indent === '' ? rendered.join('\n') : rendered.map((line) => line.replace(/^/gm, indent)).join('\n');
    return `<${tag}${attrs}>\n${body}\n</${tag}>`;
  };
  const block: DirijenBlockPrompt = {
    kind: 'block',
    slug: normalizedSlug,
    tag,
    attributes,
    children,
    custom(childTag, childOptions) {
      return createDirijenCustomBlock(block, childTag, childOptions);
    },
    append(child) {
      if (child.parent !== block) {
        throw new Error(
          `createDirijenCustomBlock: <${child.tag}> belongs to <${child.parent.tag}>, not <${tag}>`,
        );
      }
      if (!children.includes(child)) children.push(child);
      return child;
    },
    render,
    toString: render,
    toJSON(): DirijenPromptBlockData {
      return {
        kind: 'block',
        slug: normalizedSlug,
        tag,
        attributes,
        children: children.map((child) => child.toJSON()),
      };
    },
  };
  return block;
}

/**
 * Create a custom child tag bound to a parent from `createDirijenBlockPrompt`.
 * Passing the parent is required so the child can validate and attach itself.
 */
export function createDirijenCustomBlock(
  parent: DirijenBlockPrompt,
  tag: string,
  options: DirijenCustomBlockOptions = {},
): DirijenCustomBlock {
  if (parent?.kind !== 'block' || typeof parent.append !== 'function') {
    throw new Error('createDirijenCustomBlock: parent must be created by createDirijenBlockPrompt');
  }
  const normalizedTag = normalizeTagName(tag);
  const attributes = normalizeAttributes(options.attributes);
  const render = (): string => {
    const attrs = renderAttributes(attributes);
    if (options.body === undefined) return `<${normalizedTag}${attrs} />`;
    return `<${normalizedTag}${attrs}>\n${options.body}\n</${normalizedTag}>`;
  };
  const child: DirijenCustomBlock = {
    kind: 'custom',
    parent,
    tag: normalizedTag,
    attributes,
    ...(options.body !== undefined ? { body: options.body } : {}),
    render,
    toString: render,
    toJSON(): DirijenCustomBlockData {
      return {
        kind: 'custom',
        tag: normalizedTag,
        parentTag: parent.tag,
        attributes,
        ...(options.body !== undefined ? { body: options.body } : {}),
      };
    },
  };
  parent.append(child);
  return child;
}
