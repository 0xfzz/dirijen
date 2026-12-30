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
const BLOCK_TAG_PATTERN = /^dirijen_([a-z][a-z0-9_]*)$/;
const ATTRIBUTE_NAME_PATTERN = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
const MAX_BLOCK_DEPTH = 32;

function decodeEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      switch (named) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          return match;
      }
    },
  );
}

interface ParsedOpenTag {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly selfClosing: boolean;
  readonly end: number;
}

function skipWhitespace(input: string, index: number): number {
  let cursor = index;
  while (cursor < input.length && /\s/.test(input[cursor] ?? '')) cursor += 1;
  return cursor;
}

function parseOpenTag(input: string, start: number): ParsedOpenTag | null {
  if (input[start] !== '<') return null;
  let cursor = start + 1;
  const nameStart = cursor;
  while (cursor < input.length && /[A-Za-z0-9_-]/.test(input[cursor] ?? '')) cursor += 1;
  const name = input.slice(nameStart, cursor);
  if (!TAG_PATTERN.test(name)) return null;
  const attributes: Record<string, string> = {};
  for (;;) {
    cursor = skipWhitespace(input, cursor);
    const char = input[cursor];
    if (char === undefined) return null;
    if (char === '>') return { name, attributes, selfClosing: false, end: cursor + 1 };
    if (char === '/' && input[cursor + 1] === '>') {
      return { name, attributes, selfClosing: true, end: cursor + 2 };
    }
    const keyStart = cursor;
    while (cursor < input.length && !/[\s=/>]/.test(input[cursor] ?? '')) cursor += 1;
    const key = input.slice(keyStart, cursor);
    if (!ATTRIBUTE_NAME_PATTERN.test(key)) return null;
    cursor = skipWhitespace(input, cursor);
    let rawValue = '';
    if (input[cursor] === '=') {
      cursor = skipWhitespace(input, cursor + 1);
      const quote = input[cursor];
      if (quote === '"' || quote === "'") {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < input.length && input[cursor] !== quote) cursor += 1;
        if (input[cursor] !== quote) return null;
        rawValue = input.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < input.length && !/[\s/>]/.test(input[cursor] ?? '')) cursor += 1;
        rawValue = input.slice(valueStart, cursor);
      }
    }
    attributes[key] = decodeEntities(rawValue);
  }
}

function parseCloseTag(input: string, start: number): { readonly name: string; readonly end: number } | null {
  if (input[start] !== '<' || input[start + 1] !== '/') return null;
  let cursor = start + 2;
  const nameStart = cursor;
  while (cursor < input.length && /[A-Za-z0-9_-]/.test(input[cursor] ?? '')) cursor += 1;
  const name = input.slice(nameStart, cursor);
  if (!TAG_PATTERN.test(name)) return null;
  cursor = skipWhitespace(input, cursor);
  if (input[cursor] !== '>') return null;
  return { name, end: cursor + 1 };
}

function normalizeParsedBody(rawBody: string): string {
  let body = rawBody;
  if (body.startsWith('\n')) body = body.slice(1);
  const lastNewline = body.lastIndexOf('\n');
  if (lastNewline >= 0 && /^[ \t]*$/.test(body.slice(lastNewline + 1))) {
    body = body.slice(0, lastNewline);
  }
  const lines = body.split('\n');
  let commonIndent: number | null = null;
  for (const line of lines) {
    if (line.trim() === '') continue;
    const indent = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    if (commonIndent === null || indent < commonIndent) commonIndent = indent;
  }
  if (commonIndent !== null && commonIndent > 0) {
    const remove = new RegExp(`^[ \\t]{0,${commonIndent}}`);
    body = lines.map((line) => (line.trim() === '' ? '' : line.replace(remove, ''))).join('\n');
  }
  return decodeEntities(body);
}

function findClosingTag(input: string, start: number, tag: string, depth: number): number {
  if (depth > MAX_BLOCK_DEPTH) return -1;
  let cursor = start;
  while (cursor < input.length) {
    const next = input.indexOf('<', cursor);
    if (next === -1) return -1;
    if (input.startsWith(`</${tag}`, next)) {
      const close = parseCloseTag(input, next);
      if (close !== null && close.name === tag) return next;
    }
    if (input[next + 1] !== '/') {
      const open = parseOpenTag(input, next);
      if (open !== null && open.name === tag) {
        if (open.selfClosing) {
          cursor = open.end;
          continue;
        }
        const innerClose = findClosingTag(input, open.end, tag, depth + 1);
        if (innerClose === -1) return -1;
        const innerClosed = parseCloseTag(input, innerClose);
        cursor = innerClosed?.end ?? next + 1;
        continue;
      }
    }
    cursor = next + 1;
  }
  return -1;
}

function parseRootBlockAt(
  input: string,
  start: number,
  depth: number,
): { readonly block: DirijenPromptBlockData; readonly end: number } | null {
  if (depth > MAX_BLOCK_DEPTH) return null;
  const open = parseOpenTag(input, start);
  if (open === null) return null;
  const rootMatch = BLOCK_TAG_PATTERN.exec(open.name);
  if (rootMatch === null) return null;
  const slug = rootMatch[1] ?? '';
  if (open.selfClosing) {
    return {
      block: {
        kind: 'block',
        slug,
        tag: open.name,
        attributes: open.attributes,
        children: [],
      },
      end: open.end,
    };
  }
  const children: DirijenCustomBlockData[] = [];
  let cursor = open.end;
  for (;;) {
    cursor = skipWhitespace(input, cursor);
    if (cursor >= input.length) return null;
    if (input[cursor] === '<' && input[cursor + 1] === '/') {
      const close = parseCloseTag(input, cursor);
      if (close === null || close.name !== open.name) return null;
      return {
        block: {
          kind: 'block',
          slug,
          tag: open.name,
          attributes: open.attributes,
          children,
        },
        end: close.end,
      };
    }
    const childOpen = parseOpenTag(input, cursor);
    if (childOpen === null) return null;
    if (childOpen.name.startsWith('dirijen_')) return null;
    if (childOpen.selfClosing) {
      children.push({
        kind: 'custom',
        tag: childOpen.name,
        parentTag: open.name,
        attributes: childOpen.attributes,
      });
      cursor = childOpen.end;
      continue;
    }
    const closeIndex = findClosingTag(input, childOpen.end, childOpen.name, depth + 1);
    if (closeIndex === -1) return null;
    const close = parseCloseTag(input, closeIndex);
    if (close === null) return null;
    children.push({
      kind: 'custom',
      tag: childOpen.name,
      parentTag: open.name,
      attributes: childOpen.attributes,
      body: normalizeParsedBody(input.slice(childOpen.end, closeIndex)),
    });
    cursor = close.end;
  }
}

/**
 * Parse one `<dirijen_{slug}>` prompt block back into the same structured data
 * model produced by `createDirijenBlockPrompt(...).toJSON()`. Returns `null` for
 * malformed markup, non-`dirijen_` root tags, nested `dirijen_` roots, or
 * trailing non-whitespace content.
 */
export function parseDirijenPromptBlock(raw: string): DirijenPromptBlockData | null {
  if (typeof raw !== 'string') return null;
  const start = skipWhitespace(raw, 0);
  if (start >= raw.length) return null;
  const parsed = parseRootBlockAt(raw, start, 0);
  if (parsed === null) return null;
  if (skipWhitespace(raw, parsed.end) !== raw.length) return null;
  return parsed.block;
}

/**
 * Extract every well-formed top-level `<dirijen_{slug}>` block from mixed
 * prompt text. Malformed fragments are skipped so callers can inspect trusted
 * prompt decorations without crashing on partial model output.
 */
export interface DirijenPromptBlockMatch {
  readonly block: DirijenPromptBlockData;
  /** Start offset of the `<dirijen_...>` root tag in the source text. */
  readonly start: number;
  /** End offset immediately after the closing root tag. */
  readonly end: number;
  /** Exact source slice for the matched root block. */
  readonly raw: string;
}

/**
 * Locate every well-formed top-level `<dirijen_{slug}>` block in mixed text,
 * including its exact source range so callers can strip or migrate legacy
 * inline context blocks without re-rendering them.
 */
export function findDirijenPromptBlocks(raw: string): DirijenPromptBlockMatch[] {
  if (typeof raw !== 'string' || raw === '') return [];
  const blocks: DirijenPromptBlockMatch[] = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const next = raw.indexOf('<dirijen_', cursor);
    if (next === -1) break;
    const parsed = parseRootBlockAt(raw, next, 0);
    if (parsed === null) {
      cursor = next + 1;
      continue;
    }
    blocks.push({
      block: parsed.block,
      start: next,
      end: parsed.end,
      raw: raw.slice(next, parsed.end),
    });
    cursor = parsed.end;
  }
  return blocks;
}

/** Extract every well-formed top-level `<dirijen_{slug}>` block from mixed text. */
export function parseDirijenPromptBlocks(raw: string): DirijenPromptBlockData[] {
  return findDirijenPromptBlocks(raw).map((match) => match.block);
}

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

export interface DirijenReferenceLineRange {
  readonly start: number;
  readonly end: number;
}

/** Structural reference entry accepted by the Dirijen referenced-context block formatter. */
export interface DirijenReferenceBlockEntry {
  readonly kind: string;
  readonly name: string;
  readonly detail?: string | undefined;
  readonly path: string;
  readonly range?: DirijenReferenceLineRange | undefined;
  readonly context?: string | undefined;
  readonly snippet?: string | undefined;
  readonly excerpt?: string | undefined;
}

export interface FormatDirijenReferencesOptions {
  readonly cwd?: string | undefined;
  /** Human-readable label for a reference kind; defaults to the raw kind. */
  readonly labelFor?: ((kind: string) => string) | undefined;
}

function referenceRangeSuffix(range: DirijenReferenceLineRange | undefined): string {
  if (range === undefined) return '';
  return range.start === range.end ? `:${range.start}` : `:${range.start}-${range.end}`;
}

function referenceFenceFor(text: string): string {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    if (char === '`') run += 1;
    else run = 0;
    longest = Math.max(longest, run);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * Keep untrusted text from closing or spoofing prompt blocks: neutralize every
 * `dirijen_*` root tag plus the block's own child tags.
 */
export function neutralizeDirijenTags(text: string, childTags: readonly string[]): string {
  const tags = ['dirijen_[a-z0-9_]+', ...childTags.map(normalizeTagName)].join('|');
  return text.replace(
    new RegExp(`<(\\/?)\\s*(${tags})\\b`, 'gi'),
    (_match, slash: string, tag: string) => `‹${slash}${tag}`,
  );
}

function neutralizeReferenceBlockTags(text: string): string {
  return neutralizeDirijenTags(text, ['reference']);
}

function referenceLeafName(label: string): string {
  const trimmed = label.trim();
  const trailingSlash = /[\\/]$/.test(trimmed);
  const parts = trimmed.split(/[\\/]/).filter((part) => part !== '');
  if (parts.length === 0) return label;
  return `${parts[parts.length - 1] ?? label}${trailingSlash ? '/' : ''}`;
}

/** Resolve a workspace path relative to `cwd` while preserving trailing slashes. */
export function relativeReferencePath(path: string, cwd?: string | undefined): string {
  const target = path.trim();
  if (target === '' || !cwd) return target;
  const normalizedTarget = target.replace(/\\/g, '/');
  const trailingSlash = /\/+$/.test(normalizedTarget);
  const trimmedTarget = normalizedTarget.replace(/\/+$/, '');
  const normalizedCwd = cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalizedCwd === '') return trailingSlash ? `${trimmedTarget}/` : trimmedTarget;
  if (trimmedTarget === normalizedCwd) {
    const leaf = referenceLeafName(target);
    return trailingSlash && !leaf.endsWith('/') ? `${leaf}/` : leaf;
  }
  if (trimmedTarget.startsWith(`${normalizedCwd}/`)) {
    const rel = trimmedTarget.slice(normalizedCwd.length + 1);
    return trailingSlash && !rel.endsWith('/') ? `${rel}/` : rel;
  }
  return trailingSlash ? `${trimmedTarget}/` : trimmedTarget;
}

const REFERENCED_CONTEXT_NOTE =
  'User-referenced files, folders, code selections, and diffs. Paths are relative to the session workspace unless absolute.';

/**
 * Render the canonical `<dirijen_referenced_context>` block from ordered
 * prompt references. Shared by the web host and any runtime consumer so the
 * Dirijen prompt-block format has one implementation.
 */
export function formatDirijenReferencesBlock(
  references: readonly DirijenReferenceBlockEntry[],
  options: FormatDirijenReferencesOptions = {},
): string | undefined {
  if (references.length === 0) return undefined;
  const labelFor = options.labelFor ?? ((kind: string) => kind);
  const block = createDirijenBlockPrompt('referenced_context', {
    note: REFERENCED_CONTEXT_NOTE,
  });
  for (const [idx, ref] of references.entries()) {
    const kindLabel = labelFor(ref.kind);
    const rawName = ref.name.trim();
    const rel = relativeReferencePath(ref.path, options.cwd);
    const suffix = referenceRangeSuffix(ref.range);
    const displayTarget = neutralizeReferenceBlockTags(`${rel || rawName}${suffix}`);
    const metaParts: string[] = [];
    if (ref.path && rel !== ref.path) metaParts.push(`path: ${neutralizeReferenceBlockTags(ref.path)}`);
    if (ref.context) metaParts.push(neutralizeReferenceBlockTags(ref.context));
    const meta = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
    const header = `[${idx + 1}] ${kindLabel}: ${displayTarget}${meta}`;
    const attrs: Record<string, string | number> = {
      index: idx + 1,
      kind: ref.kind,
    };
    if (rawName !== '') attrs['name'] = rawName;
    const targetPath = rel || rawName;
    if (targetPath !== '') attrs['path'] = targetPath;
    if (ref.path && rel !== ref.path) attrs['absolute-path'] = ref.path;
    if (ref.range) {
      attrs['start'] = ref.range.start;
      attrs['end'] = ref.range.end;
    }
    if (ref.context !== undefined && ref.context.trim() !== '') {
      attrs['context'] = ref.context.trim();
    }
    const body = neutralizeReferenceBlockTags((ref.snippet ?? ref.excerpt ?? '').trim());
    const fence = body === '' ? undefined : referenceFenceFor(body);
    const renderedBody = fence === undefined ? header : `${header}\n${fence}\n${body}\n${fence}`;
    block.custom('reference', { attributes: attrs, body: renderedBody });
  }
  return block.render();
}
