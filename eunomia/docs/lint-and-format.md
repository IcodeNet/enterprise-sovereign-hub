# Lint and format

Goal: one lint and one format check for all of `eunomia`, the same in CI, in
the pre-commit hook, and on your machine.

## Commands

Run these from `eunomia/`:

    pnpm lint            # oxlint, errors fail the run
    pnpm format:check    # oxfmt, fails if any file needs formatting
    pnpm format          # oxfmt --write, fixes formatting in place

CI runs `lint` and `format:check` in the `verify-eunomia` job. The
pre-commit hook (`lefthook.yml` at the repo root) formats and lints staged
`eunomia` files for you.

The pre-push hook also runs an API startup preflight (`pnpm prepush:startup-check`
in `apps/api`) after loading `apps/api/.env` when present. It blocks pushes if
required runtime env vars are missing (for example auth token map or CORS
origin allowlist).

## Config files

- `.oxlintrc.json`: rules and ignored paths for lint.
- `.oxfmtrc.json`: ignored paths for the formatter.

Both files are strict JSON. They reject unknown keys, so reasons cannot be
written inside them. Reasons live here instead.

## Why four lint rules are off

| Rule | Why it is off |
| --- | --- |
| `oxc/no-async-endpoint-handlers` | It is an Express rule. The API uses Fastify, which awaits async handlers. |
| `no-underscore-dangle` | It flags `const _exhaustive: never = value`, the TypeScript idiom that makes a `switch` exhaustive. |
| `unicorn/no-array-sort` | Its fix is `toSorted`, which needs ES2023. Every tsconfig here targets ES2022. |
| `unicorn/no-array-reverse` | Same ES2022 reason. |

Turning the two array rules off has a cost: nothing now stops an in-place
`.sort()` on a shared array. That bug has happened once, in
`apps/api/src/agent/eunomia-agent.ts`, and was fixed by sorting a copy. When you
sort a list you did not create, copy it first: `[...list].sort(...)`.

## Where files are ignored

`e2e/` (the .NET project) is ignored by both tools. It is listed in the
`.oxlintrc.json` `ignorePatterns`, the `.oxfmtrc.json` `ignorePatterns`, and the
lefthook `exclude` entries. If you add another ignored folder, update all three.
