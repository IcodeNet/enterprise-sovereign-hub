# 06. Personas and test data

Good evals need customers whose data actually produces the edge case their name promises.

## Principles `[PRACTICE]`

- **One identity registry.** Persona ids live in one file with no imports, so any runner (unit tests, evals, end-to-end) can load it. Dataset rows reference a persona by id, and the dataset schema rejects an id that does not exist.
- **Distinctive data per persona.** A persona called "over the protection limit" must actually hold more than the limit at one banking group. A persona that reuses another's data under a new name tests nothing new.
- **Multi-turn conversations, not just single questions.** Corrections, follow-ups, topic switches, a frustrated or vulnerable customer; each turn with expected intent, tool and tone.
- **Question banks are a source of phrasings and categories, not a copy target.** Write Eunomia's own questions for Eunomia's own products.

## Eunomia today

Demo profiles live in `apps/web/app/chat/model/demo-profiles.ts`, the token map in `apps/api/src/auth/demo-tokens.ts`, and their data in `packages/tools/src/mock-store.ts`: a standard multi-bank saver, a joint account, an ISA holder, a customer over the protection limit, and a sparse profile.

## Next steps

1. Use every profile in an eval, not just in a tools test: customer-006 (over the limit at one banking group) existed in the mock data, but no eval case used it until 2026-11-02, and the first cases for it failed 25 of 27 trials. Give every profile data that reproduces its edge case; check it with a tools test (the over-limit test in `packages/tools/src/eunomia-tools.test.ts` is the pattern).
2. Add a `persona` field to eval dataset rows, validated against the registry.
3. Write persona-driven multi-turn conversations with expected intent, tool and tone per turn.
4. Add partner-bank firm reference numbers (FRN) to the mock data so shared-licence FSCS cases can be tested (two brands, one licence, one limit).
