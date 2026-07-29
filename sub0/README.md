# RuleTwin on Sub0

This directory is the **real Sub0 backend definition** for RuleTwin, authored in the current
documented Sub0 syntax (verified against `https://docs.lingoql.com`, index `…/llms.txt`). It is the
source of truth that is imported/recreated in a Sub0 project at `https://sub0.app`.

```text
sub0/
  models/          13 Sub0 models (flat field maps, real field types)
  abi/             22 Sub0 endpoints (protected sql_query actionables, webhook, cron)
  policies/        access-control.json — the tenant/role matrix enforced inside the ABIs
  migrations/      001_unique_indexes.sql — UNIQUE indexes (applied via direct DB client)
```

## Why the previous files were replaced

The earlier `sub0/` files used a `{ "table", "fields", "constraints":[{"unique":[…]}] }` model shape
and an ABI vocabulary (`insert_if_absent`, `unique_by`, `accessor:"queue"`, `verify_hmac`) that does
**not exist** in the current Sub0 product. They were logical sketches, not importable Sub0. Every
file here now follows the documented syntax. See `../docs/SUB0_MIGRATION_PLAN.md` §5 for the
file-by-file validity assessment and §2–§3 for the verified capability findings and the gaps
(no model-level unique constraints; DDL blocked at the API layer; deterministic evaluation kept in
Node) with the safe alternative used for each.

## Database

RuleTwin selects **PostgreSQL** for relational integrity, `INSERT … ON CONFLICT` upserts,
transactional multi-statement SQL, and `SELECT … FOR UPDATE SKIP LOCKED` job claiming.

## Deploy checklist

1. Create a project at `https://sub0.app` and select PostgreSQL.
2. Recreate the 13 models from `models/` (field-for-field).
3. Recreate the 27 endpoints from `abi/`.
4. Set the Sub0/LingoQL environment variables from `../.env.example`
   (`RULETWIN_JWT_KEY`, `RULETWIN_WEBHOOK_SECRET`, …) in the LingoQL dashboard. Never paste secrets
   into these files.
5. Apply `migrations/001_unique_indexes.sql` with a direct DB client (`psql`).
6. From the Node app, run `BACKEND_MODE=sub0 npm run sub0:validate` (offline) then
   `npm run sub0:health`, `npm run sub0:bootstrap`, and `npm run sub0:verify`.
7. Capture the project API base URL, the demo run IDs, dataset checksum, and policy hashes in
   `../docs/SUB0_INTEGRATION_REPORT.md`.

Until steps 1–7 are completed with a real account, `docs/IMPLEMENTATION_COMPLETENESS.md` keeps Sub0
as *implemented locally; live verification pending* — not "deployed".
