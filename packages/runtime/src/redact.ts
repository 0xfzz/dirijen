/**
 * Deterministic secret redaction for text that leaves the runtime — recall
 * digests, and anything else a caller may paste elsewhere.
 *
 * Ordered, pattern based, and dependency free: PEM blocks first (they span
 * lines and would swallow later rules), then bearer/JWT/known token prefixes,
 * then credentials embedded in URLs, query strings, `key=value` assignments,
 * and environment lines, and finally email addresses. Replacement keeps the
 * surrounding syntax (`Bearer [REDACTED]`, `password=[REDACTED]`,
 * `https://user:[REDACTED]@host`) so redacted text stays readable, and
 * `count` is the exact number of replacements made.
 *
 * The rule list is a registry: `DEFAULT_REDACTION_RULES` is the baseline, and
 * callers can append host/provider-specific rules with `createRedactor()` and
 * inject the resulting `Redactor` into runtime, view-compiler, or recall paths.
 * `redactSecrets` remains the default-rules helper.
 */

export const REDACTED = '[REDACTED]';

export interface RedactionResult {
  text: string;
  count: number;
}

export interface RedactionRule {
  /** Stable identifier for diagnostics and tests. */
  readonly id: string;
  readonly pattern: RegExp;
  /** Replacement builder; receives the match and positional capture groups. */
  readonly replace: (match: string, groups: readonly string[]) => string;
}

export interface Redactor {
  /** Ordered rules applied by this redactor (defaults, then injected extras). */
  readonly rules: readonly RedactionRule[];
  redact(text: string): RedactionResult;
}

const PEM_RE = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*-----/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;
const TOKEN_PREFIX_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|rk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|drj_(?:coord|agent|lease|rt)_[A-Za-z0-9_-]{16,})\b/g;
const URL_CREDENTIALS_RE = /(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi;
const ASSIGNMENT_RE =
  /\b(api[_-]?key|apikey|secret|client[_-]?secret|password|passwd|pwd|token|access[_-]?token|authorization)(\s*[:=]\s*)(['"]?)([^\s"',]+)\3/gi;
const QUERY_PARAM_RE = /([?&](?:access_token|api_key|apikey|password|token|secret)=)([^&\s]+)/gi;
const ENV_LINE_RE =
  /^(\s*[A-Za-z_][A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY)[A-Za-z0-9_]*=).+$/gim;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function defineRule(id: string, pattern: RegExp, replace: RedactionRule['replace']): RedactionRule {
  return Object.freeze({ id, pattern, replace });
}

/**
 * Baseline ordered rules. Patterns are generic credential shapes (including
 * common token prefixes) so existing redaction behavior is preserved exactly.
 */
export const DEFAULT_REDACTION_RULES: readonly RedactionRule[] = Object.freeze([
  // 1. PEM private-key blocks (multi-line).
  defineRule('pem-private-key', PEM_RE, () => REDACTED),
  // 2. Bearer tokens: keep the scheme word, redact the credential itself.
  defineRule('bearer-token', BEARER_RE, () => `Bearer ${REDACTED}`),
  // 3. JWTs.
  defineRule('jwt', JWT_RE, () => REDACTED),
  // 4. Access-key ids.
  defineRule('aws-access-key', AWS_KEY_RE, () => REDACTED),
  // 5. Known token prefixes.
  defineRule('token-prefix', TOKEN_PREFIX_RE, () => REDACTED),
  // 6. Credentials embedded in a URL authority.
  defineRule('url-credentials', URL_CREDENTIALS_RE, (match, groups) => {
    const [prefix, password, at] = groups;
    if (password === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}${at ?? '@'}`;
  }),
  // 7. Credential-shaped query parameters (before generic assignments so `&next=...` is preserved).
  defineRule('query-param', QUERY_PARAM_RE, (match, groups) => {
    const [prefix, value] = groups;
    if (value === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}`;
  }),
  // 8. `key = value` / `key: value` assignments for credential-shaped keys.
  //    A value already handled above (`Bearer [REDACTED]`, `[REDACTED]&...`,
  //    or a bare `Bearer` whose credential the bearer rule redacted) is left alone.
  defineRule('credential-assignment', ASSIGNMENT_RE, (match, groups) => {
    const [key, separator, quote, value] = groups;
    if (value === REDACTED || value?.startsWith(`${REDACTED}&`) || value?.toLowerCase() === 'bearer') {
      return match;
    }
    return `${key ?? ''}${separator ?? ''}${quote ?? ''}${REDACTED}${quote ?? ''}`;
  }),
  // 9. Environment lines whose variable name smells like a credential.
  defineRule('env-line', ENV_LINE_RE, (match, groups) => {
    const [prefix] = groups;
    if (match.slice(prefix?.length ?? 0) === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}`;
  }),
  // 10. Email addresses.
  defineRule('email', EMAIL_RE, () => REDACTED),
]);

/** Clone the pattern so each redactor owns its regex state and always runs globally. */
function prepareRule(rule: RedactionRule): RedactionRule {
  const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
  return {
    id: rule.id,
    pattern: new RegExp(rule.pattern.source, flags),
    replace: rule.replace,
  };
}

/** Apply one rule, counting only replacements that actually changed the text. */
function applyRule(text: string, rule: RedactionRule): RedactionResult {
  let count = 0;
  const regex = rule.pattern;
  regex.lastIndex = 0;
  const out = text.replace(regex, (match: string, ...rest: unknown[]) => {
    // String.prototype.replace appends (offset, fullString) after capture groups;
    // when a named-group object is present, it comes after fullString.
    const rawCaptures = rest.slice(0, typeof rest.at(-1) === 'object' ? -3 : -2);
    const groups = rawCaptures.map((part) => (typeof part === 'string' ? part : ''));
    const replacement = rule.replace(match, groups);
    if (replacement !== match) count += 1;
    return replacement;
  });
  regex.lastIndex = 0;
  return { text: out, count };
}

/**
 * Create a redactor from the default rules plus optional host/vendor rules.
 * Extra rules are appended in order, so they can cover token shapes the
 * baseline does not know without changing default behavior.
 */
export function createRedactor(extraRules: readonly RedactionRule[] = []): Redactor {
  const rules = Object.freeze([...DEFAULT_REDACTION_RULES, ...extraRules].map(prepareRule));
  return Object.freeze({
    rules,
    redact(text: string): RedactionResult {
      let count = 0;
      let current = text;
      for (const rule of rules) {
        const result = applyRule(current, rule);
        current = result.text;
        count += result.count;
      }
      return { text: current, count };
    },
  });
}

/** Default-rules engine shared by `redactSecrets` and runtime paths without an override. */
export const DEFAULT_REDACTOR: Redactor = createRedactor();

export function redactSecrets(text: string): RedactionResult {
  return DEFAULT_REDACTOR.redact(text);
}
