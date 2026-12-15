/**
 * The GitHub workflows stay hardened (E10, item 8 of section 4 in
 * docs/industrialisation/18-e10-deployment-inventory.md).
 *
 * - Every action a workflow uses is pinned by its full commit id (40
 *   hexadecimal characters), with the version it stands for in a comment
 *   after it: `uses: actions/checkout@<commit> # v4.4.0`. A version tag such
 *   as `@v4` is a label its owner can move to other code at any time; a commit
 *   id names one exact copy of the code, so a moved tag cannot change what CI
 *   runs. The same action is pinned to the same commit in every file.
 * - Every workflow has a top-level `permissions:` block. GitHub gives each
 *   job a short-lived token for this repository; without the block the token
 *   gets the repository's default permissions, which can include writing.
 *   The Eunomia and course workflows ask for read only (`contents: read`).
 *   publish-book.yml is the one exception: it publishes the course book to
 *   GitHub Pages, which needs its own write permissions.
 * - .github/dependabot.yml (GitHub's weekly dependency-update pull requests)
 *   still covers the Eunomia workspace, the actions and both Dockerfiles,
 *   and still holds back the OpenTelemetry versions @langfuse/otel does not
 *   accept yet (its npm `ignore` entries).
 *
 * The files are read as text (no YAML package is a direct dependency here),
 * with \n or \r\n line endings (a Windows checkout).
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const REPO = new URL("../../", import.meta.url);
const WORKFLOWS = new URL(".github/workflows/", REPO);

/** Workflows whose token must be exactly read-only. */
const READ_ONLY = ["ai-eval-gate.yml", "ci.yml", "eunomia-pr.yml", "secret-scan.yml"];
/** The one workflow allowed other permissions, and the ones it may have. */
const PUBLISH_BOOK = "publish-book.yml";
const PUBLISH_BOOK_PERMISSIONS = { contents: "write", pages: "write", "id-token": "write" };

function lines(text) {
  return text.split(/\r?\n/);
}

/**
 * Every `uses:` value in a workflow, with its line number, the action, the
 * ref after `@` and the trailing comment (without `#`), if any.
 */
export function actionUses(text) {
  const found = [];
  lines(text).forEach((line, index) => {
    const match = /^\s*(?:-\s+)?uses:\s*(\S+)\s*(?:#\s*(.*\S))?\s*$/.exec(line);
    if (!match) return;
    const [, value, comment] = match;
    const at = value.lastIndexOf("@");
    found.push({
      line: index + 1,
      value,
      action: at === -1 ? value : value.slice(0, at),
      ref: at === -1 ? "" : value.slice(at + 1),
      comment: comment ?? "",
    });
  });
  return found;
}

/** Why a `uses:` entry is not pinned, or null when it is. */
export function pinProblem(use) {
  // A local action (a folder in this repository) is reviewed with the code.
  if (use.value.startsWith("./")) return null;
  if (use.value.startsWith("docker://")) {
    return /@sha256:[0-9a-f]{64}$/.test(use.value)
      ? null
      : "a docker:// image must be pinned by @sha256 digest";
  }
  if (!use.ref) return "no @ref at all";
  if (!/^[0-9a-f]{40}$/.test(use.ref)) return `"@${use.ref}" is not a full 40-character commit id`;
  if (!/^v\d+(\.\d+)*$/.test(use.comment))
    return "the commit id needs its version in a trailing comment, e.g. # v4.4.0";
  return null;
}

/**
 * The top-level `permissions:` block as { scope: level }, the string for a
 * one-line form (`permissions: read-all`), or null when there is none.
 */
export function topLevelPermissions(text) {
  const all = lines(text);
  const start = all.findIndex((line) => line.startsWith("permissions:"));
  if (start === -1) return null;
  const inline = all[start]
    .replace(/^permissions:/, "")
    .replace(/#.*$/, "")
    .trim();
  if (inline) return inline;
  const scopes = {};
  for (const line of all.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const match = /^\s+([\w-]+):\s*([\w-]+)\s*(?:#.*)?$/.exec(line);
    if (!match) break;
    scopes[match[1]] = match[2];
  }
  return scopes;
}

function workflowFiles() {
  return readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
}

function readWorkflow(name) {
  return readFileSync(new URL(name, WORKFLOWS), "utf8");
}

test("actionUses reads each uses line, its ref and its comment", () => {
  const text = [
    "steps:",
    "  - uses: actions/checkout@" + "a".repeat(40) + " # v4.4.0",
    "  - name: Node\r",
    "    uses: actions/setup-node@v4",
    "  - uses: ./local/action",
  ].join("\n");
  const uses = actionUses(text);
  assert.equal(uses.length, 3);
  assert.deepEqual(
    uses.map(({ line, action, ref, comment }) => ({ line, action, ref, comment })),
    [
      { line: 2, action: "actions/checkout", ref: "a".repeat(40), comment: "v4.4.0" },
      { line: 4, action: "actions/setup-node", ref: "v4", comment: "" },
      { line: 5, action: "./local/action", ref: "", comment: "" },
    ],
  );
});

/** pinProblem for the first `uses:` line of a snippet. */
function check(line) {
  return pinProblem(actionUses(line)[0]);
}

test("pinProblem accepts a commit id with its version and refuses the rest", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(check(`- uses: actions/checkout@${sha} # v4.4.0`), null);
  assert.equal(check("- uses: ./local/action"), null);
  assert.equal(check(`- uses: docker://alpine@sha256:${"f".repeat(64)}`), null);
  assert.match(check("- uses: actions/checkout@v4"), /not a full 40-character commit id/);
  assert.match(check("- uses: actions/checkout@main"), /not a full 40-character commit id/);
  assert.match(check(`- uses: actions/checkout@${sha.slice(0, 7)} # v4`), /not a full/);
  assert.match(check(`- uses: actions/checkout@${sha}`), /trailing comment/);
  assert.match(check(`- uses: actions/checkout@${sha} # pinned`), /trailing comment/);
  assert.match(check("- uses: actions/checkout"), /no @ref/);
  assert.match(check("- uses: docker://alpine:3"), /sha256/);
});

test("topLevelPermissions reads the block, a one-line form, or its absence", () => {
  assert.deepEqual(topLevelPermissions("on: push\npermissions:\n  contents: read\n\njobs:\n"), {
    contents: "read",
  });
  assert.deepEqual(
    topLevelPermissions(
      "permissions:\r\n  # why\r\n  contents: read\r\n  pages: write\r\njobs:\r\n",
    ),
    {
      contents: "read",
      pages: "write",
    },
  );
  assert.equal(topLevelPermissions("permissions: read-all\njobs:\n"), "read-all");
  // A job's own block is indented, so it is not the top-level one.
  assert.equal(topLevelPermissions("jobs:\n  a:\n    permissions:\n      contents: write\n"), null);
});

test("the workflow folder holds the workflows this check knows about", () => {
  assert.deepEqual(workflowFiles(), [...READ_ONLY, PUBLISH_BOOK].sort());
});

test("every action in every workflow is pinned by full commit id, with its version", () => {
  const problems = [];
  for (const name of workflowFiles()) {
    for (const use of actionUses(readWorkflow(name))) {
      const problem = pinProblem(use);
      if (problem) problems.push(`${name}:${use.line} ${use.value}: ${problem}`);
    }
  }
  assert.deepEqual(problems, [], "unpinned actions:\n" + problems.join("\n"));
});

test("each action is pinned to one commit and one version across all workflows", () => {
  const seen = new Map();
  const problems = [];
  for (const name of workflowFiles()) {
    for (const use of actionUses(readWorkflow(name))) {
      if (use.value.startsWith("./") || use.value.startsWith("docker://")) continue;
      const pin = `${use.ref} # ${use.comment}`;
      const first = seen.get(use.action);
      if (!first) seen.set(use.action, { pin, where: `${name}:${use.line}` });
      else if (first.pin !== pin) {
        problems.push(
          `${use.action}: ${name}:${use.line} has ${pin}, ${first.where} has ${first.pin}`,
        );
      }
    }
  }
  assert.ok(seen.size > 0, "no actions found: is the workflow folder path right?");
  assert.deepEqual(problems, []);
});

test("the Eunomia and course workflows give their token read-only access", () => {
  for (const name of READ_ONLY) {
    assert.deepEqual(
      topLevelPermissions(readWorkflow(name)),
      { contents: "read" },
      `${name} must start with "permissions:\\n  contents: read"`,
    );
    assert.doesNotMatch(
      readWorkflow(name),
      /^[ \t]+permissions:/m,
      `${name}: a job asking for more must be reviewed and this check updated`,
    );
  }
});

test("publish-book.yml keeps only the permissions publishing to GitHub Pages needs", () => {
  assert.deepEqual(topLevelPermissions(readWorkflow(PUBLISH_BOOK)), PUBLISH_BOOK_PERMISSIONS);
});

test("Dependabot covers the Eunomia workspace, the actions and both Dockerfiles, weekly", () => {
  const text = readFileSync(new URL(".github/dependabot.yml", REPO), "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /^version: 2$/m);
  const entries = text
    .split(/\n(?=\s{2}- package-ecosystem:)/)
    .slice(1)
    .map((entry) => ({
      ecosystem: /package-ecosystem:\s*"?([\w-]+)"?/.exec(entry)[1],
      text: entry,
    }));
  const entry = (ecosystem) => {
    const match = entries.find((e) => e.ecosystem === ecosystem);
    assert.ok(match, `dependabot.yml has no ${ecosystem} entry`);
    return match.text;
  };
  assert.match(entry("npm"), /directory:\s*"\/eunomia"/);
  assert.match(entry("github-actions"), /directory:\s*"\/"/);
  assert.match(entry("docker"), /-\s*"\/eunomia\/apps\/api"/);
  assert.match(entry("docker"), /-\s*"\/eunomia\/apps\/web"/);
  for (const { ecosystem, text: body } of entries) {
    assert.match(body, /interval:\s*"weekly"/, `${ecosystem}: weekly schedule`);
    const limit = /open-pull-requests-limit:\s*(\d+)/.exec(body);
    assert.ok(
      limit && Number(limit[1]) <= 5,
      `${ecosystem}: an open pull request limit of 5 or fewer`,
    );
    assert.match(body, /groups:/, `${ecosystem}: updates grouped`);
  }
});

test("Dependabot holds back the OpenTelemetry versions @langfuse/otel does not accept yet", () => {
  // Remove this test with the ignore entries once @langfuse/otel accepts them.
  const text = readFileSync(new URL(".github/dependabot.yml", REPO), "utf8").replace(/\r\n/g, "\n");
  const npm = text.split(/\n(?=\s{2}- package-ecosystem:)/).find((e) => /"npm"/.test(e));
  assert.ok(npm, "dependabot.yml has no npm entry");
  const held = {
    "@opentelemetry/exporter-trace-otlp-http": ">= 0.300.0",
    "@opentelemetry/otlp-exporter-base": ">= 0.300.0",
    "@opentelemetry/api": ">= 1.10.0",
  };
  for (const [name, range] of Object.entries(held)) {
    const escaped = name.replace(/[/.]/g, "\\$&");
    assert.match(
      npm,
      new RegExp(`- dependency-name: "${escaped}"\\n\\s+versions: \\["${range}"\\]`),
      `npm: ignore ${name} at ${range}`,
    );
  }
});
