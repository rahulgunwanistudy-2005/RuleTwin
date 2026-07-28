# LingoQL deployment handoff

This directory contains a topology specification, not a verified deployable manifest.

## Required target

- Public frontend/static service.
- Sub0 backend service.
- Simulation-shard background worker.
- Authenticated WebSocket or supported long-running realtime service.
- Scheduled stale-run/reference reconciliation job.
- Provisioned PostgreSQL, queue, and supported upload/object storage.

## Account-dependent procedure

1. Verify current LingoQL service/resource names in official documentation and the connected account.
2. Deploy the Sub0 backend first and run contract tests.
3. Provision database, queue, and storage resources.
4. Deploy workers and the realtime service with secret references.
5. Deploy the frontend with generated API/realtime URLs in `public/config.js` or platform environment injection.
6. Schedule the reconciler.
7. Seed synthetic demo data only.
8. Run `npm run check` locally and the equivalent integration/benchmark suite against the deployment.
9. Record resource IDs, deployment logs, live URL, and screenshots.
10. Update `docs/IMPLEMENTATION_COMPLETENESS.md` from “Needs human/account integration” to verified only after successful testing.

## Secrets

Configure `SESSION_SECRET`, `WEBHOOK_SECRET`, and `PUBLISHED_API_KEY` in platform secret management. Never expose the webhook or API secret to browser code.
