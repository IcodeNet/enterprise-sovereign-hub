# API baselines

A **baseline** is a frozen copy of the partner API's specification (the
OpenAPI file that describes every route under `/public/v1`, what it accepts
and what it returns) as it stood when that major version was released.
Partners have built against it, so every later version of the API must still
accept everything it accepted and still return everything it promised.

| File | What it is |
|------|------------|
| [`public-api.v1.openapi.json`](public-api.v1.openapi.json) | `/public/v1`, spec version `1.0.0`, seven paths. A byte-for-byte copy of [`../public-api.openapi.json`](../public-api.openapi.json) taken on 15 December 2026 from `industrialisation/eunomia` at commit [`2d1c285`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/2d1c285) ("E12: README "Run it" fixed and platform-key --help without a database"). The spec itself last changed in commit [`665c483`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/665c483), which made write requests belong to the partner that showed them ([issue #47](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47), "Scope partner write requests to the partner's key"). |

## The check

`pnpm api:compat` in `eunomia/` runs
[`scripts/check-api-compat.mjs`](../../scripts/check-api-compat.mjs). It
compares the current spec ([`docs/public-api.openapi.json`](../public-api.openapi.json),
generated from the API's code) with the baseline and fails, naming each
problem and its route, on a **breaking change**: a change that can stop a
partner's working code from working. These count as breaking:

- a path or a method (GET, POST, PUT and so on) removed;
- a response field removed or renamed, or a field that was always present
  becoming optional;
- a new required request field or parameter, or an optional one made
  required;
- a narrowed type or list of allowed values (an enum), or a tighter limit on
  what a request may send (length, number range, pattern);
- fewer allowed key names (`propertyNames`) for an object in a request;
- a response list that no longer describes its entries (its `items` removed);
- a response status code removed;
- a stricter sign-in: an operation's `security` changed so that a caller
  signed in the way the baseline allowed is refused (a new scope, a second
  sign-in method, or a changed definition of the method; a changed definition
  is reported as such, once per method and operation, naming the method with
  its old and new definition, and anything else stricter on the same
  operation, such as a new scope on another method, is reported as well).

A looser sign-in (an operation that now lets in a caller the baseline refused,
or anyone) passes, since no partner's code breaks, but the check prints it as
a "Note:" line for the reviewer: opening a route up is a security decision.
In GitHub Actions the note is also a warning (a `::warning` line), so it shows
on the pull request's checks page.
A redefined method gets no looser note on an operation that already accepted
it, by that name, in the baseline: there the change is the breaking
redefinition above. On an operation that did not accept it in the baseline,
accepting it now is a new way in, so the note is still printed.

The check reads only the OpenAPI keys and schema keywords this spec uses. Any
other one, such as `$ref`, `oneOf`, a response's `headers` or an operation's
`callbacks`, stops it with exit code 2 instead of passing something it has
not read; extend the script and its tests first.

Adding things passes: new paths, new optional request fields, new response
fields and new enum values in responses (partners must ignore what they do not
know, as [`../public-api.md`, "Versioning"](../public-api.md#versioning) says).

"Eunomia checks" (the CI workflow run on every pull request) runs it. The
script's tests are in
[`scripts/check-api-compat.test.mjs`](../../scripts/check-api-compat.test.mjs),
run by `pnpm test`.

## When a baseline may be replaced

**Only when a new major version is released on purpose, and that is an owner
decision.** Do not edit or replace `public-api.v1.openapi.json` to make the
check pass: a failing check means the change would break partners on v1.

What to do instead:

1. Make the change additive (a new optional field, a new path) so v1 keeps its
   promises, or
2. Ask the owner for a new major version. Removing or renaming anything means
   `/public/v2`, with v1 kept running for a support period the owner sets
   ([doc 22](../industrialisation/22-e12-packaging-inventory.md#4-next-small-prs),
   item 15). When it is agreed, add `public-api.v2.openapi.json` next to this
   file and keep the v1 baseline for as long as v1 is served.
