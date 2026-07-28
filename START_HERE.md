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

Read these next:

1. `README.md`
2. `docs/IMPLEMENTATION_COMPLETENESS.md`
3. `docs/PROJECT_QUALITY_AUDIT.md`
4. `docs/ARCHITECTURE.md`
5. `lingoql/DEPLOYMENT.md`
6. `sub0/README.md`

## Submission blocker

Do not state that RuleTwin uses a deployed Sub0 backend or is hosted on LingoQL until you have completed those account-specific steps and captured evidence. The local Node/SQLite adapter exists for development, testing, and a deterministic fallback only.
