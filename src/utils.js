import crypto from 'node:crypto';

export const now = () => new Date().toISOString();

export const uid = (prefix = 'id') =>
  `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;

export const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export const hash = (value) =>
  crypto
    .createHash('sha256')
    .update(typeof value === 'string' ? value : stable(value))
    .digest('hex');

export const hmac = (secret, body) =>
  crypto.createHmac('sha256', secret).update(body).digest('hex');

export function safeHex(left, right) {
  try {
    const leftBuffer = Buffer.from(left || '', 'hex');
    const rightBuffer = Buffer.from(right || '', 'hex');
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
  } catch {
    return false;
  }
}

export function safeString(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function base64UrlEncode(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
}

export function base64UrlDecode(value) {
  return Buffer.from(value, 'base64url').toString('utf8');
}
