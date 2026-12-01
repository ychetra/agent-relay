// @ts-check

const credentials = [
  /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g,
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[a-z]+-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g,
  /\bBearer[ \t]+[A-Za-z0-9_.+/=-]{16,}/gi,
];
const assignment = /\b(?:[\w-]+[_-])?(?:key|token|secret|password)\b["']?[ \t]*=(?![=>])[ \t]*(?:"([^"\s]+)"|'([^'\s]+)'|([^\s"'\x60,;]+))/gi;
const email = /\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+\b/gi;

/** @param {string} text */
function redactCredentials(text) {
  text = text.replace(assignment, (match, doubleQuoted, singleQuoted, bare) => {
    const value = doubleQuoted ?? singleQuoted ?? bare;
    return value.length >= 16 && /[a-z]/i.test(value) && /\d/.test(value) ? '[redacted]' : match;
  });
  for (const pattern of credentials) text = text.replace(pattern, '[redacted]');
  return text;
}

/** @param {string} text */
export function containsCredentials(text) {
  return redactCredentials(text) !== text;
}

/** @param {string[]} values */
export function refuseSecrets(values) {
  if (values.some(containsCredentials)) {
    throw new Error('Task text contains a possible credential.');
  }
}

/** @param {string} text */
export function redact(text) {
  return redactCredentials(text).replace(email, '[redacted]');
}
