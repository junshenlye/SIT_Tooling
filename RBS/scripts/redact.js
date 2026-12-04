// Keeps the shape of a request and hides what could identify you or unlock your account.
const SECRET = /token|password|passwd|secret|session|cookie|auth|email|mail|name|matric|nric|phone|mobile|user|staff|student|owner|booker|purpose|remark|desc/i;
const HARMLESS = /^(|true|false|-?\d{1,6}|\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]{2} \d{4}|\d{1,2}:\d{2}(:\d{2})?)$/;

export function redact(value, key = '') {
  if (Array.isArray(value)) return value.slice(0, 5).map(item => redact(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redact(item, name)]));
  }
  const text = String(value ?? '');
  if (SECRET.test(key)) return '<hidden>';
  if (/^[\[{]/.test(text)) {
    try { return redact(JSON.parse(text), key); } catch { /* treated as text */ }
  }
  return HARMLESS.test(text) ? text : `<text ${text.length}>`;
}

export function redactBody(body = '', type = '') {
  if (!body) return null;
  if (type.includes('json')) {
    try { return redact(JSON.parse(body)); } catch { return '<unreadable>'; }
  }
  if (type.includes('x-www-form-urlencoded')) {
    return Object.fromEntries([...new URLSearchParams(body)].map(([key, value]) => [key, redact(value, key)]));
  }
  return `<${type.split(';')[0] || 'unknown'} ${body.length} bytes>`;
}
