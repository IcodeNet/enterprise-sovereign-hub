# Versions and the changelog: a proposal

> **Status: proposal, waiting for the owner.** Nothing here is in force yet. No
> package version has been raised, and no git tag or GitHub release has been made:
> those are owner decisions ([doc 22](industrialisation/22-e12-packaging-inventory.md),
> items 13 and 14). The owner may change any part of this before anything is
> published (doc 22, item 12, the licence, comes first).

Written for [doc 22, item 6](industrialisation/22-e12-packaging-inventory.md#4-next-small-prs)
(E12, packaging and developer experience, [issue #13](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/13)).
The changelog it refers to is [`CHANGELOG.md`](../CHANGELOG.md) in `eunomia/`.

## Where things stand today

- Every package in the workspace is `0.1.0` and private; nothing raises a version.
- The partner API's specification ([`public-api.openapi.json`](public-api.openapi.json),
  the generated description of `/public/v1`) says `info.version: "1.0.0"`, set by
  hand in `apps/api/src/routes/public-api-spec.ts`, with no rule for when it changes.
- The released v1 specification is frozen in
  [`api-baselines/public-api.v1.openapi.json`](api-baselines/public-api.v1.openapi.json),
  and `pnpm api:compat` fails a pull request that would break a partner's working code
  ([`api-baselines/README.md`](api-baselines/README.md)).
- Images are named by their git commit (`EUNOMIA_RELEASE`), which says which build
  runs but not whether it is newer or compatible.

## The proposed rule

### 1. Semantic versioning for each package

Each package that is published gets a version of the form `MAJOR.MINOR.PATCH`
([Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)), raised on its own:

| Part | Raised when | Example |
|------|-------------|---------|
| MAJOR | A change can stop working code that uses the package | A client method removed or renamed |
| MINOR | Something new is added and everything that worked still works | A new client method for a new route |
| PATCH | A fix that changes nothing anyone relies on | A wrong error message corrected |

Today that means `@eunomia/client` (the partner API's TypeScript client) and
`@eunomia/design-tokens` (shared colours and type), the only two packages that can be
packed. Packages used only inside this workspace stay at `0.1.0` until one is
published. The first public version number of the client is part of the owner's
decision to publish it (doc 22, item 13).

### 2. The partner API's version follows the frozen v1 baseline

- The MAJOR part of the specification's `info.version` is always the number in the
  path: `/public/v1` is `1.x.y`.
- MINOR goes up with an addition that `pnpm api:compat` accepts: a new route, a new
  response field, a new allowed value, a new optional request field.
- PATCH goes up with a change to the specification's wording only (descriptions),
  where no route, field or rule changes.
- The pull request that makes the change raises `info.version` in
  `public-api-spec.ts` and regenerates the specification. The baseline file is not
  changed for a MINOR or PATCH change.
- Once the client is published, its MINOR goes up whenever the specification's MINOR
  does (it gains the new methods and fields), and its MAJOR matches the API's MAJOR.

### 3. A breaking change needs a new major version, which the owner decides

A change that `pnpm api:compat` refuses is not made to `/public/v1`. Either it is made
additive instead, or it becomes `/public/v2` with specification version `2.0.0`, a new
baseline file and a new client MAJOR version. Starting a v2 is an owner decision, and
so is how long `/public/v1` keeps running after it ships (doc 22, item 15).

### 4. Every pull request that changes behaviour adds a changelog line

- A pull request that changes what someone running or building on Eunomia can notice
  (the API, the client, the web app, a setting, a start-up rule, an upgrade step)
  adds one line under **Unreleased** in [`CHANGELOG.md`](../CHANGELOG.md), in the
  right group (Added, Changed or Fixed), in plain English, with a link to the pull
  request.
- A change someone must act on when upgrading also goes under "Read before
  upgrading".
- Pull requests that only change tests, internal docs or CI do not need a line.
- The reviewer checks for the line; nothing enforces it automatically yet.

### 5. At a release

When the owner releases a version, the **Unreleased** heading becomes that version
and its date, and a new empty **Unreleased** goes above it. Tagging, GitHub releases,
publishing the client (doc 22, item 13) and publishing images (doc 22, item 14) stay
owner decisions.

## Questions for the owner

1. Accept, change or reject sections 1 to 5.
2. Should the internal packages keep `0.1.0` (proposed), or move in step with a single
   product version?
3. Should the product as a whole (the images) also get a readable version, such as
   `1.0.0`, alongside the commit it is built from?
