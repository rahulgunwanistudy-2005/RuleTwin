-- RuleTwin unique-index migration (PostgreSQL)
--
-- WHY THIS FILE EXISTS
-- Sub0 model files (sub0/models/*.json) support `indexable` and `fts`, but the current
-- Sub0 model syntax has no field-level or composite UNIQUE declaration. Sub0 also blocks
-- DDL (ALTER/DROP/TRUNCATE/RENAME) at the API layer, so these unique indexes must be applied
-- ONCE with a direct database client against the provisioned PostgreSQL instance.
--
-- These indexes make RuleTwin's idempotency and de-duplication invariants DATABASE-ENFORCED,
-- not merely application-checked. The ABIs (sub0/abi/*.json) use `INSERT ... ON CONFLICT`
-- against exactly these constraints.
--
-- Apply with:  psql "$RULETWIN_PG_URL" -f sub0/migrations/001_unique_indexes.sql
-- Reverse with the DROP statements at the bottom.

BEGIN;

-- One membership per (organization, user).
CREATE UNIQUE INDEX IF NOT EXISTS ux_memberships_org_user
  ON memberships (organization_id, user_id);

-- One program slug per organization.
CREATE UNIQUE INDEX IF NOT EXISTS ux_programs_org_slug
  ON programs (organization_id, slug);

-- One policy version identifier per program.
CREATE UNIQUE INDEX IF NOT EXISTS ux_policy_versions_program_version
  ON policy_versions (program_id, version);

-- Identical dataset snapshots are de-duplicated per organization by checksum.
CREATE UNIQUE INDEX IF NOT EXISTS ux_datasets_org_checksum
  ON datasets (organization_id, checksum);

-- Simulation run idempotency key is unique per organization.
CREATE UNIQUE INDEX IF NOT EXISTS ux_simulation_runs_org_idem
  ON simulation_runs (organization_id, idempotency_key);

-- One job per (run, shard).
CREATE UNIQUE INDEX IF NOT EXISTS ux_simulation_jobs_run_shard
  ON simulation_jobs (run_id, shard_index);

-- Insert-once results per (run, applicant).
CREATE UNIQUE INDEX IF NOT EXISTS ux_simulation_results_run_applicant
  ON simulation_results (run_id, applicant_key);

-- One published endpoint slug per organization.
CREATE UNIQUE INDEX IF NOT EXISTS ux_published_endpoints_org_slug
  ON published_endpoints (organization_id, slug);

-- API key hashes are globally unique.
CREATE UNIQUE INDEX IF NOT EXISTS ux_api_keys_key_hash
  ON api_keys (key_hash);

-- Webhook event identity is unique per (organization, provider, external_event_id).
CREATE UNIQUE INDEX IF NOT EXISTS ux_webhook_events_identity
  ON webhook_events (organization_id, provider, external_event_id);

COMMIT;

-- Rollback (run manually if needed):
-- DROP INDEX IF EXISTS ux_webhook_events_identity;
-- DROP INDEX IF EXISTS ux_api_keys_key_hash;
-- DROP INDEX IF EXISTS ux_published_endpoints_org_slug;
-- DROP INDEX IF EXISTS ux_simulation_results_run_applicant;
-- DROP INDEX IF EXISTS ux_simulation_jobs_run_shard;
-- DROP INDEX IF EXISTS ux_simulation_runs_org_idem;
-- DROP INDEX IF EXISTS ux_datasets_org_checksum;
-- DROP INDEX IF EXISTS ux_policy_versions_program_version;
-- DROP INDEX IF EXISTS ux_programs_org_slug;
-- DROP INDEX IF EXISTS ux_memberships_org_user;
