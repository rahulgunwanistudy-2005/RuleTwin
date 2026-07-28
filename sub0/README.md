# Sub0 integration contract — not a deployed backend

The files in this directory document RuleTwin's required entities, uniqueness constraints, policies, and interface behavior. They are **logical contracts**, not a claim that the JSON is directly importable into the current Sub0 product.

Before submission:

1. Open the current official Sub0 documentation/AI builder.
2. Recreate the models, relationships, validation, indexes, tenant policies, upload interface, simulation job interface, decision API, and signed webhook behavior.
3. Preserve the invariants described in `docs/ARCHITECTURE.md`.
4. Run the same contract and benchmark tests against the deployed backend.
5. Record exact Sub0 resource identifiers and screenshots in the README.

The project is not hackathon-compliant until this has been completed and verified.
