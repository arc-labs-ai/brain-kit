// @ts-check
/**
 * Secret redaction for everything the hooks send to Brain or write to a log.
 *
 * Redaction is pattern-based and errs toward removing too much: a value that
 * looks like a credential is replaced by `[REDACTED]` even when it is not one.
 */

export const REDACTED = "[REDACTED]";

/** Names whose `NAME=value` / `"name": "value"` assignment is treated as secret. */
const SECRET_NAME =
  "[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|passwd|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|authorization|auth[_-]?(?:token|key|header)|session[_-]?key|signing[_-]?key|client[_-]?secret|dsn)[A-Za-z0-9_.-]*";

/**
 * A short number or boolean is a setting such as `MAX_TOKENS=1500`, not a secret.
 * @param {string} value
 */
function isPlainSetting(value) {
  return /^(?:\d{1,6}|true|false|on|off|yes|no)$/i.test(value);
}

/**
 * Words that follow "password is" / "token was" in ordinary prose and are not
 * a credential: "the password is required", "the token is expired".
 */
const PROSE_NON_SECRET = new Set(
  (
    "a an the this that these those it its not no never now still also only just " +
    "required optional needed missing empty blank wrong incorrect invalid valid correct " +
    "set unset stored hashed encrypted salted rotated reset changed expired revoked " +
    "sent shown logged printed redacted hidden masked known unknown same different " +
    "too very in on at of for from to by with without being been be shared " +
    "case-sensitive sensitive secret long short weak strong saved kept read used"
  ).split(" "),
);

/** Prose that names a credential and then gives it: "the password is hunter2". */
const PROSE_SECRET =
  /\b((?:password|passphrase|passcode|passwd|pwd|pw|pin|secret|(?:api|access|secret|private|signing)[ _-]?key|(?:bearer |auth |access |api |refresh |session )?token)(?:\s+for\s+[\w.@:/-]+)?\s*(?:\s(?:is|was)|=|:)\s*["'`]?)([^\s"'`,;]*[^\s"'`,;.!?)])/gi;

/** Query parameters that carry a credential in a URL. */
const URL_SECRET_PARAM =
  /([?&](?:key|apikey|api_key|sig|signature|code|auth|token|access_token|id_token|refresh_token|password|pass|pwd|secret|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature)=)[^&#\s"'`]+/gi;

/** Text just before a hex run that marks it as a git object name. */
const GIT_CONTEXT =
  /\b(?:commit|commits|committed|sha|sha-1|sha1|hash|rev|revision|merge|merged|cherry-pick(?:ed)?|revert(?:ed)?|checkout|rebase(?:d)?|tree|blob|tag|head|git)\b[^.\n]{0,40}$|\/(?:commit|tree|blob|compare)\/[^\s]*$/i;

/** Text just before a 64-char hex run that marks it as a content digest. */
const DIGEST_CONTEXT = /\b(?:sha-?256|digest|checksum)\b[^.\n]{0,40}$|sha256:$/i;

/**
 * A run of 32 or more hex digits in one case is a secret unless the text
 * before it names a git object (up to 40 digits) or a content digest (64).
 * @param {string} hex
 * @param {number} offset
 * @param {string} whole
 */
function hexRun(hex, offset, whole) {
  if (!/[a-f]/i.test(hex)) return hex;
  const before = whole.slice(Math.max(0, offset - 60), offset);
  if (hex.length <= 40 && GIT_CONTEXT.test(before)) return hex;
  if (hex.length === 64 && DIGEST_CONTEXT.test(before)) return hex;
  return REDACTED;
}

/** @type {Array<[RegExp, string | ((substring: string, ...args: any[]) => string)]>} */
const RULES = [
  // PEM blocks: private keys, certificates' keys, OpenSSH keys.
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
    REDACTED,
  ],
  // Authorization header values, and "bearer <token>" in any case.
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
  [/\b(bearer)\s+(?!token\b)[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // Credentials embedded in a URL: scheme://user:pass@host, scheme://token@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[A-Za-z0-9._~+=-]{16,}@/gi, `$1${REDACTED}@`],
  // Credentials in a URL's query string: ?token=…, &X-Amz-Signature=…
  [URL_SECRET_PARAM, `$1${REDACTED}`],
  // JSON / YAML style: "api_key": "value"
  [
    new RegExp(`(["']?${SECRET_NAME}["']?\\s*:\\s*)("[^"]*"|'[^']*')`, "gi"),
    `$1"${REDACTED}"`,
  ],
  // .env / shell style: API_KEY=value, export TOKEN="value", --password=value
  [
    new RegExp(`\\b(${SECRET_NAME})(\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s"'\`]+)`, "gi"),
    (
      /** @type {string} */ all,
      /** @type {string} */ name,
      /** @type {string} */ eq,
      /** @type {string} */ value,
    ) =>
      isPlainSetting(value) || value.startsWith(REDACTED)
        ? all
        : `${name}${eq}${REDACTED}`,
  ],
  // Well-known provider token shapes.
  [/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, REDACTED],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
  [/\bnpm_[A-Za-z0-9]{30,}/g, REDACTED],
  // JSON Web Tokens.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // Any other long mixed-case alphanumeric run with digits: an opaque key.
  // Lowercase hex (git SHAs, digests) and plain words do not match.
  [
    /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+=-]*[a-z])(?=[A-Za-z0-9_+=-]*[A-Z])(?=[A-Za-z0-9_+=-]*[0-9])[A-Za-z0-9_+=-]{32,}(?![A-Za-z0-9_+/=-])/g,
    REDACTED,
  ],
  // A credential given in prose: "the password is hunter2", "token: abc123".
  [
    PROSE_SECRET,
    (
      /** @type {string} */ all,
      /** @type {string} */ lead,
      /** @type {string} */ value,
    ) =>
      value.includes(REDACTED) ||
        PROSE_NON_SECRET.has(value.toLowerCase().replace(/[.!?)]+$/, ""))
        ? all
        : `${lead}${REDACTED}`,
  ],
  // Single-case hex of 32+ digits: a key or token, unless it names a git
  // object or a content digest.
  [/(?<![A-Za-z0-9_])(?:[0-9a-f]{32,}|[0-9A-F]{32,})(?![A-Za-z0-9_])/g, hexRun],
];

/**
 * Replace every credential-looking value in `text` with `[REDACTED]`.
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  let out = text;
  for (const [pattern, replacement] of RULES) {
    // @ts-ignore -- String.replace accepts both overloads; the union is fine at runtime.
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Whether `text` reads as source code or raw tool output rather than a fact.
 * Facts stored by the hooks are prose; anything that fails this is dropped.
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeCode(text) {
  if (text.includes("```")) return true;
  const lines = text.split("\n");
  if (lines.length > 6) return true;
  const symbols = (text.match(/[{};<>=()[\]$|\\]/g) ?? []).length;
  if (text.length > 0 && symbols / text.length > 0.08) return true;
  return /^\s*(?:import |export |function |const |let |var |def |class |fn |pub |#include|SELECT |INSERT |diff --git|@@ )/m.test(
    text,
  );
}
