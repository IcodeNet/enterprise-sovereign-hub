/**
 * Optional files and folders the offline gate (`pnpm eval:gate`) looks for
 * that do not exist today (issue #57). If one appeared, the gate would read
 * it and its result could change without any pinned input changing, so:
 *
 * - `pnpm eval:manifest` (and `--check`) refuses while any of them exists,
 *   naming it;
 * - `pnpm eval:reproduce` refuses to run while any of them exists.
 *
 * How this list was found: the gate was run once with every failed file
 * lookup logged (a Node preload wrapping the `fs` read, exists and stat
 * functions, passed to the gate's child processes too). Apart from the gate's
 * own temporary files and the package resolver's guesses, these were the only
 * project paths it looked for and did not find. Paths are relative to the
 * `eunomia/` folder; the gate runs in `packages/evals/` (`pnpm --filter`),
 * which is why the maintenance file is under that folder.
 *
 * Kept in its own file (not in gate-manifest-cli.ts, which runs when loaded)
 * so the reproduce command can import it too.
 */
import type { ExpectedAbsent } from "./gate-manifest.js";

export const EXPECTED_ABSENT: ExpectedAbsent[] = [
  {
    path: "clients/eunomia/tools.json",
    reason:
      "the default installation's tool settings: if present, the app would connect record tools (reads and writes against a real system) instead of using none",
  },
  {
    path: "packages/evals/data/maintenance.json",
    reason:
      "the maintenance switch file, read from the folder the gate runs in (./data/maintenance.json): if present and switched on, the app would refuse chat turns and cases would fail",
  },
  {
    path: "clients/eunomia/corpus",
    reason:
      "the default installation's own folder of knowledge passages: if present, the FAQ (frequently asked questions) cases would be answered from it instead of the built-in passages",
  },
  {
    path: "clients/eunomia/sample-data/accounts.json",
    reason:
      "the default installation's own mock accounts: if present, they would replace domains/savings/sample-data/accounts.json",
  },
  {
    path: "clients/eunomia/sample-data/faqs.json",
    reason:
      "the default installation's own FAQ (frequently asked questions) answers: if present, they would replace domains/savings/sample-data/faqs.json",
  },
  {
    path: "clients/eunomia/sample-data/products.json",
    reason:
      "the default installation's own mock savings products: if present, they would replace domains/savings/sample-data/products.json",
  },
];
