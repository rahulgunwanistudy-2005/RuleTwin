import { log } from '../logger.js';
import { uid } from '../utils.js';
import { mapSub0Response, mapSub0Transport } from './sub0-errors.js';

const REDACTED = '[redacted]';
const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'api_key',
  'api_key_hash',
  'secret',
  'encryption_key',
  'authorization',
]);

// Deep-redact sensitive keys before anything is logged. Never log raw request bodies or headers.
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, inner] of Object.entries(value)) {
      output[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : redact(inner);
    }
    return output;
  }
  return value;
}

// Minimal, dependency-free HTTP client for a deployed Sub0 backend.
// Endpoints are reached at POST {baseUrl}/{resource}; auth is a Bearer JWT.
export class Sub0Client {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || '').replace(/\/+$/, '');
    this.serviceToken = options.serviceToken || '';
    this.timeoutMs = Number(options.timeoutMs || 8000);
    this.maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    if (!this.baseUrl) throw new Error('Sub0Client requires a baseUrl.');
    if (typeof this.fetchImpl !== 'function') throw new Error('Sub0Client requires a fetch implementation.');
  }

  // Call a Sub0 resource. `idempotent` gates safe retries: only reads and idempotency-keyed
  // writes may be retried, never a plain create without a key.
  async call(resource, payload = {}, options = {}) {
    const correlationId = options.correlationId || uid('sub0');
    const token = options.token || this.serviceToken;
    const idempotent = Boolean(options.idempotent);
    const url = `${this.baseUrl}/${resource}`;
    const attempts = idempotent ? this.maxRetries + 1 : 1;
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const startedAt = Date.now();
      try {
        const headers = {
          'content-type': 'application/json',
          'x-correlation-id': correlationId,
        };
        if (token) headers.authorization = `Bearer ${token}`;
        if (options.extraHeaders) Object.assign(headers, options.extraHeaders);

        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const bodyText = await response.text();
        const durationMs = Date.now() - startedAt;

        if (!response.ok) {
          const retryable = idempotent && (response.status >= 500 || response.status === 429);
          log('warn', 'sub0.request.rejected', {
            correlationId,
            resource,
            status: response.status,
            durationMs,
            attempt,
            retryable,
          });
          if (retryable && attempt < attempts) {
            await backoff(attempt);
            continue;
          }
          throw mapSub0Response(response.status, bodyText, { resource });
        }

        log('info', 'sub0.request.completed', {
          correlationId,
          resource,
          status: response.status,
          durationMs,
          attempt,
        });
        return bodyText ? JSON.parse(bodyText) : null;
      } catch (error) {
        clearTimeout(timer);
        if (error?.name === 'HttpError') throw error;
        lastError = mapSub0Transport(error, { resource });
        log('warn', 'sub0.request.failed', {
          correlationId,
          resource,
          attempt,
          reason: lastError.details?.reason,
        });
        if (idempotent && attempt < attempts) {
          await backoff(attempt);
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  // Reachability probe. Any HTTP status (even 401/404) proves the backend is reachable.
  async health(options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();
    try {
      const response = await this.fetchImpl(this.baseUrl, { method: 'GET', signal: controller.signal });
      return { reachable: true, status: response.status, latencyMs: Date.now() - startedAt };
    } catch (error) {
      return { reachable: false, reason: mapSub0Transport(error, options).details?.reason };
    } finally {
      clearTimeout(timer);
    }
  }
}

function backoff(attempt) {
  const delay = Math.min(1000, 100 * 2 ** (attempt - 1));
  return new Promise((resolve) => setTimeout(resolve, delay));
}
