# RuleTwin project quality audit

Audit date: 2026-07-26
Audit method: uploaded `project-quality-audit` seven-phase pipeline
Audited target: corrected RuleTwin local reference implementation

## Executive verdict

**Local engineering verdict: converged and verified for the bounded demonstration.**

**Official hackathon-compliance verdict: not yet complete.** The project still requires a real Sub0 backend and a real LingoQL deployment under the owner's account. The files under `sub0/` and `lingoql/` are reviewed contracts and handoff material, not deployed-resource evidence.

**Full original product-vision verdict: partial.** The winning four-minute path is implemented, but the generalized arbitrary-node builder, full multi-user collaboration, threshold-sensitivity explorer, complete reference-data governance, and production object storage remain outside the delivered local implementation.

The earlier project ZIP was therefore **not completely implemented to the design we specified**. This audited version fixes every confirmed local code defect found during the audit and changes the documentation so incomplete/account-dependent work is no longer presented as finished.

## Phase 0 — census and tooling probe

- Source files in audit queue: **32**
- Source lines: **6,185**
- Language breakdown:
  - JavaScript: 30 files / 4,785 lines
  - CSS: 1 file / 1,229 lines
  - HTML: 1 file / 171 lines
- Project tags: `fullstack`, `frontend`, `backend`
- No data-science, ML, LLM, browser-extension, or research runtime was detected.

### Tooling map

| Tool | Result |
|---|---|
| Node.js | Available: v22.16.0 |
| npm | Available: 10.9.2 |
| Git | Available: 2.47.3 |
| Project syntax/JSON lint | Available: `npm run lint` |
| Project formatting gate | Available: `npm run format:check` |
| Node test runner | Available: `npm test` / `npm run test:sdk` |
| npm vulnerability audit | Available: `npm audit --omit=dev` |
| ESLint | Not installed/configured; project lint was used |
| Prettier | Not installed/configured; project format gate was used |
| Hadolint | Not installed |
| dotenv-linter | Not installed |
| Docker daemon/CLI | Not available in the audit container |
| Browser renderer | Attempted, but container Chromium could not initialize its zygote/DBus environment |

The unavailable browser/Docker tools are recorded as audit-environment limitations, not automatically classified as project defects. UI behavior was checked through source review, static asset smoke tests, API integration tests, responsive CSS review, accessibility review, and route/DOM contract checks.

## Phase 1 — tooling ground truth

Final automated results:

- `npm ci --ignore-scripts`: passed
- `npm run lint`: passed for 47 JavaScript/JSON files
- `npm run format:check`: passed
- `npm test`: **31/31 passed**
- `npm run test:sdk`: **4/4 passed**
- `npm run benchmark`: exact **300 / 15 / 85 / 70** result passed
- `npm audit --omit=dev`: **0 vulnerabilities**
- Fresh-database `npm run seed`: passed
- `npm run worker:once`: passed
- Long-running worker smoke test: remained alive until the test timeout, as expected
- Fresh-server health, session, authenticated bootstrap, HTML shell, and benchmark smoke test: passed

The SQLite experimental warning is emitted by Node.js v22's built-in `node:sqlite` module. It is documented as a local-reference implementation risk; it does not cause a test failure.

## Phase 2 — nine surface sweeps

All nine categorical sweeps were executed across the full tree.

| Sweep | Result |
|---|---|
| S1 hardcoded secrets | Only explicit test-only secrets in `tests/api.test.js`; no deployable secret committed |
| S2 debug remnants / task markers | Clean |
| S3 personal paths / portability | No personal filesystem paths; localhost appears only in local run documentation and health checks |
| S4 silent failures / unsafe type suppression | Clean |
| S5 SQL interpolation | One reviewed identifier-construction helper in `src/database.js`; table/column choices are internal and column keys are allow-listed; values remain parameterized |
| S6 direct unvalidated request properties | Clean; request parsing flows through validation helpers |
| S7 async hazards | No chained-promise or loop-await hazard found in the sweep |
| S8 sensitive values in logs | Clean |
| S9 insecure HTTP / disabled TLS | Local/test URLs and SVG XML namespaces only; no TLS verification bypass |

## Phase 3 — per-file deep read

Every source file in the 32-file queue was read against the applicable universal, frontend, and backend checks. The review covered:

- product/claim completeness;
- error handling and edge cases;
- authentication and authorization;
- input validation;
- SQL and persistence invariants;
- asynchronous state transitions;
- WebSocket protocol behavior;
- accessible UI states;
- responsive layout;
- documentation reproducibility;
- tests and benchmark alignment.

## Phase 4 — cross-file architectural pass

### 1. Entry-point and lifecycle consistency

`src/config.js` → `src/database.js` migration/seed → `src/server.js` routes → `src/simulation.js` jobs → `services/worker.js` and `src/websocket.js` were traced end-to-end. The separate worker now polls continuously instead of exiting when no job is immediately available.

### 2. API/frontend contract consistency

Every frontend API path was matched to a backend route. Bootstrap now requires a signed session, policy edits use optimistic revisions, dataset uploads are typed CSV requests, simulation status supports WebSocket and polling, and missing static assets return 404 rather than the application shell.

### 3. Persistence and concurrency consistency

Policy revision conflicts, publish-hash preconditions, database immutability, run idempotency, result insert-once behavior, webhook event uniqueness, payload conflicts, active-run reset protection, and stale-job reconciliation were checked across model, route, worker, and tests.

### 4. Security boundary consistency

The browser no longer receives the webhook secret. Published evaluation uses an API key. Webhooks use a timestamped HMAC with a replay window. WebSocket subscriptions require a run-scoped signed token, validate origin, require masked final client frames, and bound payload size. Logs do not include configured secrets or raw applicant payloads.

### 5. Data and benchmark consistency

CSV parsing and applicant validation are shared by seed, benchmark, API, and tests. Fixture-only columns such as expected decisions are stripped before snapshots and input hashes. The exact 15 / 85 / 70 benchmark is reproduced by the same evaluator used by the application.

### 6. Documentation and implementation consistency

README, architecture, security, deployment, and completeness documents were reconciled with the actual code. The Sub0/LingoQL directories now explicitly state that they are logical/account-integration handoffs, not proof of a deployed compliant backend.

## Phase 5 — issue registry and fixes

### Summary

- Confirmed issues/gaps: **29**
- Fixed in the audited project: **23**
- Explicitly marked `NEEDS_HUMAN`: **6**
- Open unlabelled issues: **0**

### Registry

| ID | Severity | Check | Issue | Resolution |
|---|---|---|---|---|
| AQ-001 | Critical | U3 | Documentation implied stronger Sub0/LingoQL completion than evidence supported | Fixed claims; actual account integration remains `NEEDS_HUMAN` |
| AQ-002 | Critical | U5 | Webhook secret was available to browser-side demo code | Fixed: signing stays server-side; browser receives no secret |
| AQ-003 | Critical | U5/B3 | WebSocket progress channel lacked a proper run-scoped authorization boundary | Fixed in `src/auth.js`, `src/websocket.js`, and API tests |
| AQ-004 | Critical | U4/DS1 | Expected/oracle fixture columns could enter stored applicant snapshots and trace input hashes | Fixed in `src/validation.js`, `src/demo.js`, benchmark, and regression test |
| AQ-005 | Critical | U3/U10 | Fresh-database `npm run seed` crashed because the seed return contract had changed | Fixed in `src/demo.js`; fresh CLI smoke and regression test added |
| AQ-006 | Major | B3 | `/api/bootstrap` exposed organization demo state without a session | Fixed in `src/server.js`; negative API test added |
| AQ-007 | Major | U3/B4 | Simulation queue and result state were not durable enough for the claimed behavior | Fixed with SQLite run/job/result tables and persisted state transitions |
| AQ-008 | Major | U4 | Retry behavior was presentation-only rather than a real thrown transient failure | Fixed with controlled fail-once behavior, attempts, checkpoint, and exact insert-once results |
| AQ-009 | Major | U3 | Scheduled reconciliation was a stub | Fixed with stale-job reconciliation command and database logic |
| AQ-010 | Major | B2 | CSV/applicant validation and upload limits were incomplete | Fixed with strict parser, schema validation, limits, duplicate IDs, and snapshot checksum |
| AQ-011 | Major | B4 | Published-version immutability was not a database-enforced invariant | Fixed with backend hash precondition and persistence guard |
| AQ-012 | Major | B1/B3 | Webhook idempotency was not atomic/payload-aware | Fixed with unique provider/event key, payload checksum conflict, HMAC, and replay window |
| AQ-013 | Major | B3 | Published decision endpoint lacked a complete credential boundary | Fixed with API-key validation and negative tests |
| AQ-014 | Major | U4 | Demo reset could destroy state while a simulation was active | Fixed with `activeRunCount` guard |
| AQ-015 | Major | U7 | Standalone worker exited when the queue was temporarily empty | Fixed with continuous polling, shutdown signals, and `worker:once` diagnostic mode |
| AQ-016 | Major | U4/U9 | Rate-limit buckets had no stale-entry cleanup | Fixed with bounded periodic pruning and test |
| AQ-017 | Major | U5 | Minimal WebSocket parser accepted unsafe/unbounded client frames | Fixed: masked final frames only, bounded payload, supported opcodes, ping/pong handling |
| AQ-018 | Major | U10 | Test coverage was too shallow for production-readiness claims | Fixed: 31 application tests plus 4 SDK tests and fresh-service smoke checks |
| AQ-019 | Major | U4/R1 | Benchmark used a parser path that could diverge from application behavior | Fixed: benchmark reuses canonical CSV and applicant validation |
| AQ-020 | Major | F1/B1 | Missing static assets could return the app shell and hide 404 defects | Fixed and tested |
| AQ-021 | Major | B5/U5 | Security headers, structured error/request logging, and public rate limits were incomplete | Fixed in server/logger/rate-limit layers |
| AQ-022 | Medium | U2 | Core source was compressed into extremely long one-line files | Fixed: application, service, test, and documentation files are structured and format-checked |
| AQ-023 | Medium | U7 | Environment variables and secret requirements were incomplete or inconsistent | Fixed in `.env.example`, config validation, README, Docker handoff |
| AQ-024 | Medium | U8/U7 | Container defaults lacked adequate deployment hardening evidence | Fixed Dockerfile/compose: non-root user, persistent data, health check, restricted filesystem |
| AQ-025 | Major | U3/F1 | General arbitrary add/delete/typed-edge visual builder is not fully implemented | `NEEDS_HUMAN`; documentation says the editor supports the winning scope-correction path only |
| AQ-026 | Major | U3/B3 | Full multi-user lifecycle, SSO, comments, and live cursors are not implemented | `NEEDS_HUMAN`; current local demo has one signed owner and organization isolation |
| AQ-027 | Medium | U3 | Threshold-sensitivity explorer is not implemented | `NEEDS_HUMAN`; current analytics cover exact impact and version regression |
| AQ-028 | Major | U3/B4 | Full reference-set CRUD/version governance and production object storage are not implemented | `NEEDS_HUMAN`; snapshot ID and bounded SQLite dataset storage are honest local substitutes |
| AQ-029 | Critical | U3/U7 | A real Sub0 backend, LingoQL services/resources, and public live URL cannot be produced without account access | `NEEDS_HUMAN`; contracts and deployment checklist supplied, but no compliance claim is made |

## Phase 6 — bounded verification loop

### Cycle 1

Automated tests were green, but deeper cross-file review found oracle-column leakage, unauthenticated bootstrap, idle worker exit, rate-limit retention, and weak WebSocket frame validation. All were fixed.

### Cycle 2

Thirty application tests and four SDK tests passed. A clean-environment worker smoke test then found the stale seed-return contract. The seed command and regression coverage were fixed.

### Cycle 3

Final clean verification passed:

- lint and format gates;
- 31 application tests;
- 4 SDK tests;
- exact benchmark;
- zero npm vulnerabilities;
- fresh database seed;
- one-cycle worker;
- long-running worker liveness;
- fresh server health/session/authenticated bootstrap/static shell smoke;
- all nine surface sweeps with only reviewed false positives/local references.

The local implementation therefore converged within the three-cycle bound.

## Applicable check results

### Universal checks

- U1 architecture/approach: pass for the bounded local reference architecture.
- U2 code quality: pass with one documented maintainability caveat—`src/server.js` remains a large explicit route dispatcher.
- U3 completeness: partial; exact gaps are labelled in `docs/IMPLEMENTATION_COMPLETENESS.md`.
- U4 error handling: pass for tested local flows.
- U5 security basics: pass for local reference mode; production secrets/account setup remain operator responsibilities.
- U6 documentation: pass and reconciled with implementation.
- U7 reproducibility: pass locally with Node.js 22.5+ and documented environment.
- U8 Git hygiene: pass for delivered tree; no repository history was available to audit.
- U9 performance basics: pass for bounded 300-row demo; no unsupported scale claim is made.
- U10 tests: pass.

### Frontend checks

- F1 flow completeness: pass for seeded winning path; generalized builder expansion is labelled partial.
- F2 responsiveness: pass by CSS/source review for mobile and desktop breakpoints.
- F3 accessibility basics: pass by semantic/ARIA/source review; no real assistive-technology lab run was possible.
- F4 performance: pass for dependency-free static frontend and bounded data.
- F5 console/asset cleanliness: static assets and missing-asset behavior tested; browser runtime rendering could not be executed in this container.

### Backend checks

- B1 API design: pass for local API.
- B2 input validation: pass for tested routes and CSV upload.
- B3 auth/middleware: pass for local signed session, API key, webhook, WebSocket, rate, and origin boundaries.
- B4 database: pass for local SQLite invariants; production Sub0/PostgreSQL migration remains `NEEDS_HUMAN`.
- B5 observability: pass for structured request/error/worker events and health status.

## Residual risks and human work

1. Implement and verify the backend in the current Sub0 product.
2. Deploy the frontend, backend, workers, real-time service, scheduler, and resources on LingoQL.
3. Run the same contract and benchmark tests against that deployment.
4. Add real account resource IDs, logs, screenshots, and a public URL.
5. Decide whether the generalized visual builder and collaboration backlog are necessary for the final judging strategy.
6. Replace the local experimental SQLite adapter with the verified deployed persistence layer.
7. Conduct a real-browser accessibility and cross-browser pass in a normal desktop environment.

## Final answer to “is everything we designed completely implemented?”

**No.** The audited ZIP completely implements and verifies the strongest bounded local winning demonstration, but not every expansion feature and not the mandatory account-dependent Sub0/LingoQL deployment. The project now says this explicitly rather than overstating completeness.
