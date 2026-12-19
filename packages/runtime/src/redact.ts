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
 */

export const REDACTED = '[REDACTED]';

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

/** Apply one rule, counting only replacements that actually changed the text. */
function applyRule(
  text: string,
  re: RegExp,
  replace: (match: string, groups: string[]) => string,
): { text: string; count: number } {
  let count = 0;
  const out = text.replace(re, (match: string, ...rest: unknown[]) => {
    // String.prototype.replace appends (offset, fullString) after capture groups;
    // when a named-group object is present, it comes after fullString.
    const rawCaptures = rest.slice(0, typeof rest.at(-1) === 'object' ? -3 : -2);
    const groups = rawCaptures.map((part) => (typeof part === 'string' ? part : ''));
    const replacement = replace(match, groups);
    if (replacement !== match) count += 1;
    return replacement;
  });
  return { text: out, count };
}

export function redactSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let current = text;
  const run = (re: RegExp, replace: (match: string, groups: string[]) => string): void => {
    const result = applyRule(current, re, replace);
    current = result.text;
    count += result.count;
  };

  // 1. PEM private-key blocks (multi-line).
  run(PEM_RE, () => REDACTED);
  // 2. Bearer tokens: keep the scheme word, redact the credential itself.
  run(BEARER_RE, () => `Bearer ${REDACTED}`);
  // 3. JWTs.
  run(JWT_RE, () => REDACTED);
  // 4. Access-key ids.
  run(AWS_KEY_RE, () => REDACTED);
  // 5. Known token prefixes.
  run(TOKEN_PREFIX_RE, () => REDACTED);
  // 6. Credentials embedded in a URL authority.
  run(URL_CREDENTIALS_RE, (match, groups) => {
    const [prefix, password, at] = groups;
    if (password === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}${at ?? '@'}`;
  });
  // 7. Credential-shaped query parameters (before generic assignments so `&next=...` is preserved).
  run(QUERY_PARAM_RE, (match, groups) => {
    const [prefix, value] = groups;
    if (value === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}`;
  });
  // 8. `key = value` / `key: value` assignments for credential-shaped keys.
  //    A value already handled above (`Bearer [REDACTED]`, `[REDACTED]&...`,
  //    or a bare `Bearer` whose credential the bearer rule redacted) is left alone.
  run(ASSIGNMENT_RE, (match, groups) => {
    const [key, separator, quote, value] = groups;
    if (value === REDACTED || value?.startsWith(`${REDACTED}&`) || value?.toLowerCase() === 'bearer') {
      return match;
    }
    return `${key ?? ''}${separator ?? ''}${quote ?? ''}${REDACTED}${quote ?? ''}`;
  });
  // 9. Environment lines whose variable name smells like a credential.
  run(ENV_LINE_RE, (match, groups) => {
    const [prefix] = groups;
    if (match.slice(prefix?.length ?? 0) === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}`;
  });
  // 10. Email addresses.
  run(EMAIL_RE, () => REDACTED);

  return { text: current, count };
}
