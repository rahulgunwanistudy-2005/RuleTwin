import { HttpError } from '../errors.js';

// Stable RuleTwin error contract. Raw Sub0 / internal errors are never forwarded to clients;
// they are mapped onto exactly these codes.
export const RULETWIN_ERROR_CODES = Object.freeze([
  'AUTH_REQUIRED',
  'ACCESS_DENIED',
  'VALIDATION_FAILED',
  'REVISION_CONFLICT',
  'POLICY_HASH_CONFLICT',
  'PUBLISHED_VERSION_IMMUTABLE',
  'IDEMPOTENCY_CONFLICT',
  'DATASET_MISMATCH',
  'RUN_NOT_COMPLETE',
  'WEBHOOK_SIGNATURE_INVALID',
  'WEBHOOK_REPLAY_EXPIRED',
  'WEBHOOK_EVENT_CONFLICT',
  'NOT_FOUND',
  'SUB0_UNAVAILABLE',
]);

const STATUS_MAP = Object.freeze({
  400: { status: 422, code: 'VALIDATION_FAILED', message: 'The backend rejected the request payload.' },
  401: { status: 401, code: 'AUTH_REQUIRED', message: 'Authentication with the backend is required.' },
  403: { status: 403, code: 'ACCESS_DENIED', message: 'The backend denied access to this resource.' },
  404: { status: 404, code: 'NOT_FOUND', message: 'The requested resource was not found.' },
  409: { status: 409, code: 'IDEMPOTENCY_CONFLICT', message: 'The request conflicts with existing backend state.' },
  422: { status: 422, code: 'VALIDATION_FAILED', message: 'The backend rejected the request payload.' },
  429: { status: 429, code: 'SUB0_UNAVAILABLE', message: 'The backend is rate limiting requests.' },
});

// A Sub0 error body may carry a hint we can promote to a more specific stable code.
const HINT_MAP = Object.freeze({
  revision: 'REVISION_CONFLICT',
  content_hash: 'POLICY_HASH_CONFLICT',
  published: 'PUBLISHED_VERSION_IMMUTABLE',
  signature: 'WEBHOOK_SIGNATURE_INVALID',
  replay: 'WEBHOOK_REPLAY_EXPIRED',
});

function specialize(defaultCode, bodyText) {
  if (typeof bodyText !== 'string') return defaultCode;
  const lower = bodyText.toLowerCase();
  for (const [hint, code] of Object.entries(HINT_MAP)) {
    if (lower.includes(hint)) return code;
  }
  return defaultCode;
}

// Map an HTTP status + optional response body from Sub0 into a stable RuleTwin HttpError.
export function mapSub0Response(status, bodyText, { resource } = {}) {
  if (status >= 500) {
    return new HttpError(503, 'SUB0_UNAVAILABLE', 'The Sub0 backend is unavailable.', { resource });
  }
  const base = STATUS_MAP[status] || {
    status: 502,
    code: 'SUB0_UNAVAILABLE',
    message: 'The Sub0 backend returned an unexpected response.',
  };
  const code = specialize(base.code, bodyText);
  return new HttpError(base.status, code, base.message, { resource });
}

// Map a transport-level failure (DNS, timeout, connection reset) into SUB0_UNAVAILABLE.
export function mapSub0Transport(error, { resource } = {}) {
  const reason = error?.name === 'AbortError' ? 'timeout' : error?.code || error?.name || 'network_error';
  return new HttpError(503, 'SUB0_UNAVAILABLE', 'The Sub0 backend could not be reached.', {
    resource,
    reason,
  });
}
