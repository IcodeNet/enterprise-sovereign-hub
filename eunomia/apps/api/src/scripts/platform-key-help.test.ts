/**
 * `platform-key --help` (and `-h`) prints the usage and exits 0 without a
 * database, so a developer can read the commands before setting one up
 * (doc 22, docs/industrialisation/22-e12-packaging-inventory.md, item 3).
 * Every real command still refuses without EUNOMIA_DATABASE_URL, with exit
 * code 2, because keys must live in the database.
 *
 * Runs the script as a separate process, as an operator would. Offline: no
 * database is reached, no model is called.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./platform-key.ts", import.meta.url));
const COMMANDS = [
  "create",
  "list",
  "rotate",
  "revoke",
  "move-legacy",
  "grant-customer",
  "revoke-customer",
  "list-customers",
];

function run(args: string[], databaseUrl?: string) {
  const env = { ...process.env };
  delete env.EUNOMIA_DATABASE_URL;
  if (databaseUrl !== undefined) env.EUNOMIA_DATABASE_URL = databaseUrl;
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    env,
    encoding: "utf-8",
    timeout: 30_000,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

for (const args of [["--help"], ["-h"], ["create", "--help"]]) {
  test(`platform-key ${args.join(" ")} prints the usage and exits 0 without a database`, () => {
    const { code, out, err } = run(args);
    assert.equal(code, 0, err);
    assert.match(out, /^Usage: pnpm --filter @eunomia\/api platform-key <command>/);
    for (const command of COMMANDS) assert.match(out, new RegExp(`^  ${command}( |$)`, "m"));
    assert.doesNotMatch(out + err, /EUNOMIA_DATABASE_URL is not set/);
  });
}

test("platform-key --help does not connect even when a database address is set", () => {
  // Port 1 on loopback: nothing answers there, so a connection attempt would fail.
  const { code, out, err } = run(["--help"], "postgres://nobody:x@127.0.0.1:1/nothing");
  assert.equal(code, 0, err);
  assert.match(out, /^Usage:/);
});

for (const args of [[], ["list"], ["create", "--name=demo", "--partner=demo-partner"]]) {
  test(`platform-key ${args.join(" ") || "(no command)"} still refuses without a database`, () => {
    const { code, out, err } = run(args);
    assert.equal(code, 2);
    assert.match(err, /EUNOMIA_DATABASE_URL is not set: keys live in the database only\./);
    assert.doesNotMatch(out, /Usage:/);
  });
}
