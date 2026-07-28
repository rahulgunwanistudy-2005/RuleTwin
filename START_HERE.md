# Start here

RuleTwin is a fully runnable **local reference implementation** of the policy-compiler demonstration. It is not yet a compliant hackathon deployment because the required account-specific Sub0 backend and LingoQL deployment cannot be created or verified without your platform account.

## Run locally

```bash
cp .env.example .env
# Replace the three secret placeholders in .env.
npm ci --ignore-scripts
npm run seed
npm start
```

Open `http://localhost:8787`.

## Audit it

```bash
npm run check
npm audit --omit=dev
```

## Validate the Sub0 backend offline

```bash
npm run sub0:validate
npm run test:sub0
```

Read these next:

1. `README.md`
2. `docs/SUB0_MIGRATION_PLAN.md`
3. `docs/SUB0_INTEGRATION_REPORT.md`
4. `docs/IMPLEMENTATION_COMPLETENESS.md`
5. `docs/PROJECT_QUALITY_AUDIT.md`
6. `docs/ARCHITECTURE.md`
7. `sub0/README.md`
8. `lingoql/DEPLOYMENT.md`

## Submission blocker

The Sub0 backend **definition** (`sub0/`) and **Node integration** (`src/backend/`) are implemented
and tested. Do not state that RuleTwin uses a *deployed* Sub0 backend or is hosted on LingoQL until
the account-specific deploy steps in `docs/SUB0_INTEGRATION_REPORT.md` §19 are completed and evidence
is captured. In `sub0` mode the app fails closed without a real backend; the SQLite `local-reference`
adapter is for development and deterministic tests only.
