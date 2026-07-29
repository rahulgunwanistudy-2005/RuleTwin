import { config } from './config.js';
import { HttpError, invariant } from './errors.js';
import { base64UrlDecode, base64UrlEncode, hash, hmac, safeString, uid } from './utils.js';

const DEMO_ORGANIZATION_ID = 'org_demo';

function signPayload(payload, secret = config.sessionSecret) {
  const encoded = base64UrlEncode(payload);
  return `${encoded}.${hmac(secret, encoded)}`;
}

function verifyPayload(token, secret = config.sessionSecret) {
  const [encoded, signature, extra] = String(token || '').split('.');
  invariant(encoded && signature && !extra, 401, 'INVALID_TOKEN', 'Authentication token is invalid.');
  invariant(safeString(signature, hmac(secret, encoded)), 401, 'INVALID_TOKEN', 'Authentication token is invalid.');
  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(encoded));
  } catch {
    throw new HttpError(401, 'INVALID_TOKEN', 'Authentication token is invalid.');
  }
  invariant(Number(payload.exp) > Math.floor(Date.now() / 1_000), 401, 'TOKEN_EXPIRED', 'Authentication token has expired.');
  return payload;
}

export function createDemoSession() {
  invariant(config.publicDemoMode, 404, 'NOT_FOUND', 'Demo sessions are disabled.');
  const issuedAt = Math.floor(Date.now() / 1_000);
  const payload = {
    kind: 'session',
    sid: uid('session'),
    sub: 'demo-owner',
    organizationId: DEMO_ORGANIZATION_ID,
    role: 'owner',
    iat: issuedAt,
    exp: issuedAt + config.sessionTtlSeconds,
  };
  return {
    token: signPayload(payload),
    expiresAt: new Date(payload.exp * 1_000).toISOString(),
    user: {
      id: payload.sub,
      organizationId: payload.organizationId,
      role: payload.role,
    },
  };
}

export function requireSession(request) {
  const authorization = request.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const payload = verifyPayload(token);
  invariant(payload.kind === 'session', 401, 'INVALID_TOKEN', 'Authentication token is invalid.');
  // The verified session token is the credential forwarded to the backend as the Bearer JWT; the
  // backend (Sub0 ABI / emulator) derives the authoritative org + role from it, never from the
  // request payload. Kept server-side only; never serialized back to the client.
  payload.token = token;
  return payload;
}

export function createRealtimeToken(session, runId) {
  const issuedAt = Math.floor(Date.now() / 1_000);
  return signPayload({
    kind: 'realtime',
    sid: session.sid,
    organizationId: session.organizationId,
    runId,
    iat: issuedAt,
    exp: issuedAt + config.realtimeTtlSeconds,
  });
}

export function verifyRealtimeToken(token, run) {
  const payload = verifyPayload(token);
  invariant(payload.kind === 'realtime', 401, 'INVALID_REALTIME_TOKEN', 'Realtime token is invalid.');
  invariant(payload.runId === run.id, 403, 'REALTIME_SCOPE_MISMATCH', 'Realtime token is not valid for this run.');
  invariant(
    payload.organizationId === run.organization_id,
    403,
    'REALTIME_SCOPE_MISMATCH',
    'Realtime token is not valid for this organization.',
  );
  return payload;
}

export function requireApiKey(request) {
  const authorization = request.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  invariant(safeString(token, config.publishedApiKey), 401, 'INVALID_API_KEY', 'A valid API key is required.');
  // Only the SHA-256 hash of the presented key is ever forwarded to the backend (api_keys stores a
  // hash + display prefix, never the plaintext key).
  return { organizationId: DEMO_ORGANIZATION_ID, role: 'api-consumer', apiKeyHash: hash(token) };
}

export const demoOrganizationId = DEMO_ORGANIZATION_ID;
