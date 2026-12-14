/**
 * The two images keep their production settings (E10, item 5 of section 4 in
 * docs/industrialisation/18-e10-deployment-inventory.md).
 *
 * Docker cannot run in every place the tests run, so this reads the
 * Dockerfiles as text and checks the lines that matter:
 * - the base image is pinned by digest (the content fingerprint of one exact
 *   image), the same in both files;
 * - NODE_ENV=production is set, after the install, so pnpm still installs the
 *   development packages the API and the web build need;
 * - USER is a user number other than root's (0), before the start command:
 *   a number, so a platform that refuses root containers can check it;
 * - the app's user owns exactly the folders the app writes to, and no more
 *   (for the API, not the whole clients/ folder, whose settings it only reads);
 * - HEALTHCHECK asks the app's own address with Node's fetch.
 * It also checks that the local demo in docker-compose.yml sets the API back
 * to development, which its demo sign-in tokens need.
 * CI's Docker builds show that the files build; this shows they say the right
 * things. Line endings may be \n or \r\n (a Windows checkout).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const WORKSPACE = new URL("..", import.meta.url);

/**
 * A Dockerfile's instructions, one entry each, with comments dropped and
 * lines ending in a backslash joined to the next.
 */
export function instructions(text) {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .replace(/\\\n/g, " ");
  return lines
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const space = line.indexOf(" ");
      return { keyword: line.slice(0, space).toUpperCase(), args: line.slice(space + 1).trim() };
    });
}

function read(path) {
  return readFileSync(new URL(path, WORKSPACE), "utf8");
}

const DIGEST = /^node:22-alpine@sha256:[0-9a-f]{64}$/;
/** `node`, the unprivileged user and group the base image creates. */
const APP_USER = "1000:1000";

/**
 * Every folder a `chown` in a RUN line hands over, in order. Commands in one
 * RUN line are split at `&&` and `;`, so a loop's body counts too.
 */
export function chownTargets(steps) {
  return (
    steps
      .filter((step) => step.keyword === "RUN")
      .flatMap((step) => step.args.split(/&&|;/))
      // A loop's body starts with `do`, which is not part of the command.
      .map((command) =>
        command
          .trim()
          .replace(/^do\s+/, "")
          .split(/\s+/),
      )
      .filter((words) => words[0] === "chown")
      .flatMap((words) =>
        words
          .slice(1)
          .filter((word) => !word.startsWith("-"))
          .slice(1),
      )
  );
}

const IMAGES = [
  {
    file: "apps/api/Dockerfile",
    healthPath: "/health",
    lastSetupStep: "pnpm install",
    // The loop's "$installation$folder" is clients/<installation>/ followed
    // by each of labels, experiments and datasets (checked below).
    writable: ['"$installation$folder"', "apps/api/data"],
  },
  {
    file: "apps/web/Dockerfile",
    healthPath: "/chat",
    lastSetupStep: "build",
    writable: ["apps/web/.next"],
  },
];

test("instructions joins continued lines, drops comments and reads \\r\\n", () => {
  const parsed = instructions(
    '# a note\r\nFROM base\r\nHEALTHCHECK --interval=30s \\\r\n  CMD ["node"]\r\n',
  );
  assert.deepEqual(parsed, [
    { keyword: "FROM", args: "base" },
    { keyword: "HEALTHCHECK", args: '--interval=30s    CMD ["node"]' },
  ]);
});

for (const image of IMAGES) {
  test(`${image.file} has the production image settings`, () => {
    const steps = instructions(read(image.file));
    const index = (keyword, match = () => true) =>
      steps.findIndex((step) => step.keyword === keyword && match(step.args));
    const cmd = index("CMD");
    assert.ok(cmd >= 0, "has a start command (CMD)");

    const from = steps.filter((step) => step.keyword === "FROM");
    assert.equal(from.length, 1, "one stage");
    assert.match(from[0].args, DIGEST, "the base image is pinned by digest");

    const env = index("ENV", (args) => /^NODE_ENV=production$/.test(args));
    const setup = steps.findLastIndex(
      (step) => step.keyword === "RUN" && step.args.includes(image.lastSetupStep),
    );
    assert.ok(env >= 0, "sets ENV NODE_ENV=production");
    assert.ok(setup >= 0 && env > setup, "NODE_ENV=production comes after the install and build");

    const users = steps.filter((step) => step.keyword === "USER");
    assert.equal(users.length, 1, "one USER line");
    assert.equal(users[0].args, APP_USER, "runs as node's user and group numbers");
    assert.ok(index("USER") < cmd, "USER comes before the start command");

    assert.deepEqual(
      chownTargets(steps).toSorted(),
      image.writable.toSorted(),
      "the app's user owns exactly the folders the app writes to",
    );
    for (const step of steps.filter((s) => s.keyword === "RUN" && s.args.includes("chown"))) {
      assert.match(step.args, /chown -R node:node /, "folders go to node's user and group");
    }

    const health = steps.find((step) => step.keyword === "HEALTHCHECK");
    assert.ok(health, "has a HEALTHCHECK");
    assert.match(health.args, /\bCMD \["node", "-e", "fetch\(/, "checks with Node's own fetch");
    assert.ok(health.args.includes(`'${image.healthPath}'`), `checks ${image.healthPath}`);
  });
}

test("chownTargets reads every chown in a RUN line, loops included", () => {
  const steps = instructions(
    'RUN mkdir -p a && for f in x y; do chown -R node:node "$f"; done && chown node:node b c\n',
  );
  assert.deepEqual(chownTargets(steps), ['"$f"', "b", "c"]);
});

test("the API image hands over only labels, experiments and datasets under clients/", () => {
  const run = instructions(read("apps/api/Dockerfile")).find(
    (step) => step.keyword === "RUN" && step.args.includes("chown"),
  ).args;
  assert.match(run, /for installation in clients\/\*\/; do/);
  assert.match(run, /for folder in labels experiments datasets; do/);
  assert.match(
    run,
    /mkdir -p "\$installation\$folder" && chown -R node:node "\$installation\$folder"/,
  );
});

test("both images use the same pinned base", () => {
  const bases = IMAGES.map(
    (image) => instructions(read(image.file)).find((step) => step.keyword === "FROM").args,
  );
  assert.equal(bases[0], bases[1]);
});

test("the compose demo runs the API as development", () => {
  const compose = read("docker-compose.yml").replace(/\r\n/g, "\n");
  const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  web:"));
  assert.match(api, /\n {6}NODE_ENV: development\n/);
});
