# Security model

## Implemented controls

- Server-side signed demo sessions; protected mutation/read endpoints require a bearer token.
- Run-scoped, organization-scoped, expiring WebSocket tokens and same-origin checks.
- Separate API key for the published decision endpoint.
- Timestamped HMAC webhooks with constant-time comparison and a five-minute replay window.
- Atomic webhook event uniqueness with payload conflict detection.
- Bounded JSON and CSV bodies, row/column limits, applicant-field validation, and safe filenames.
- Parameterized SQL and whitelisted dynamic update columns.
- Database-enforced published immutability and optimistic revision checks.
- Per-session/IP in-memory rate limits for local reference endpoints.
- Structured logs without secrets or full applicant payloads.
- Content Security Policy, frame denial, MIME sniff protection, restrictive permissions policy, and no CORS wildcard.
- Non-root, read-only Docker runtime with explicit persistent storage.

## Deployment requirements

- Store secrets in LingoQL/Sub0 secret management, not files or browser code.
- Replace demo sessions with real identity and organization membership.
- Apply platform-native distributed rate limiting.
- Use PostgreSQL/queue/object storage supported by the platform.
- Configure TLS, retention, backups, monitoring, alerting, and secret rotation.
- Complete a privacy/legal assessment before processing real applicants.

## Demonstration data

The bundled applicants are synthetic. Do not substitute real personal data in the public hackathon deployment.
