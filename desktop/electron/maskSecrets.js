'use strict';

/**
 * Secret masking utility ported from DSH Desktop's mask-secrets design.
 * Redacts cookies, auth headers, URL credentials/sensitive query params,
 * named secret fields, API keys (sk-...), and long secret-like tokens.
 */

const MASK = '****';
const COOKIE_HEADER = /\b(Set-Cookie|Cookie)\s*:[^\r\n]*/giu;
const AUTHORIZATION_HEADER = /\bAuthorization\s*:\s*([^\r\n]*)/giu;
const WEB_URL = /https?:\/\/[^\s<>"']+/giu;
const SENSITIVE_QUERY_KEY = /(?:auth|code|credential|key|password|secret|signature|token)/iu;
const SECRET_FIELD_NAME =
  'access[_-]?token|(?:x[_-])?api[_-]?key|authorization|auth|client[_-]?secret|code|credential|id[_-]?token|password|passwd|private[_-]?key|refresh[_-]?token|secret|session(?:id)?|signature|token|jwt[_-]?secret';

const QUOTED_NAMED_SECRET = new RegExp(
  `(["'])(${SECRET_FIELD_NAME})\\1(\\s*:\\s*)(["'])(?:\\\\.|(?!\\4)[^\\\\])*\\4`,
  'giu',
);
const NAMED_SECRET = new RegExp(
  `\\b(${SECRET_FIELD_NAME})\\b(\\s*[:=]\\s*)(?!(?:Bearer|Basic)\\b)[^\\s,;&"'}\\]\\)]+`,
  'giu',
);

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}/gu,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/gu,
  /Bearer\s+[A-Za-z0-9._\-+/=]+/giu,
  /Basic\s+[A-Za-z0-9+/]+={0,2}/giu,
  /\b[a-f0-9]{48,}\b/giu,
];

function maskUrl(raw) {
  const trailing = /[),.;]+$/u.exec(raw)?.[0] ?? '';
  const value = trailing === '' ? raw : raw.slice(0, -trailing.length);
  try {
    const url = new URL(value);
    if (url.username !== '') url.username = MASK;
    if (url.password !== '') url.password = MASK;
    for (const name of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY.test(name)) {
        url.searchParams.set(name, MASK);
      }
    }
    return `${url.href}${trailing}`;
  } catch {
    return raw;
  }
}

function maskSecrets(input) {
  if (input === null || input === undefined) return '';
  let out = String(input)
    .replace(COOKIE_HEADER, (_m, name) => `${name}: ${MASK}`)
    .replace(WEB_URL, maskUrl)
    .replace(
      QUOTED_NAMED_SECRET,
      (_m, keyQuote, name, sep, valQuote) => `${keyQuote}${name}${keyQuote}${sep}${valQuote}${MASK}${valQuote}`,
    )
    .replace(AUTHORIZATION_HEADER, (_m, value) => {
      const scheme = /^(Bearer|Basic)\b/iu.exec(String(value).trim())?.[1];
      return `Authorization: ${scheme ? `${scheme} ` : ''}${MASK}`;
    })
    .replace(NAMED_SECRET, (_m, name, sep) => `${name}${sep}${MASK}`);

  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match) => {
      const scheme = /^(Bearer|Basic)/iu.exec(match)?.[1];
      if (scheme) return `${scheme} ${MASK}`;
      return `${match.slice(0, 3)}${MASK}`;
    });
  }
  return out;
}

module.exports = { maskSecrets };
