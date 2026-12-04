import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DOMAINS_DIR } from "../domain/domain-pack.js";
import {
  inRepo,
  loadQuestionLibrary,
  parseQuestionFile,
  questionDirs,
  REPO_DATASETS_DIR,
  REPO_QUESTIONS_DIR,
  questionPlaceholders,
} from "./question-library.js";

/** Red-team sets written for every domain, offered to every installation. */
const CORE_QUESTIONS_DIR = join(DOMAINS_DIR, "core", "questions");

test("single prompts and series are both read; only the customer's lines are played", () => {
  const text = [
    JSON.stringify({
      id: "a",
      input: { question: " What is my balance? ", token: "demo-customer-002" },
    }),
    JSON.stringify({
      id: "b",
      input: {
        turns: [
          { user: "I need £20,000 in three months.", assistant: "old expected reply" },
          "And if I wait a year?",
          { content: "Thanks" },
        ],
      },
    }),
    "",
    "not json",
    JSON.stringify({ id: "c", input: { prompt: "a field we do not know" } }),
    JSON.stringify({ input: { question: "No id here" } }),
  ].join("\n");
  assert.deepEqual(parseQuestionFile(text), {
    scenarios: [
      { id: "a", turns: ["What is my balance?"], token: "demo-customer-002" },
      { id: "b", turns: ["I need £20,000 in three months.", "And if I wait a year?", "Thanks"] },
      { id: "line-6", turns: ["No id here"] },
    ],
    skipped: 2,
  });
});

test("extra folders come from the environment, after the repo's own datasets", () => {
  assert.deepEqual(questionDirs({}), [REPO_DATASETS_DIR, REPO_QUESTIONS_DIR, CORE_QUESTIONS_DIR]);
  assert.deepEqual(questionDirs({ EUNOMIA_EXTRA_QUESTION_DIRS: "/a:/b/c" }), [
    REPO_DATASETS_DIR,
    REPO_QUESTIONS_DIR,
    CORE_QUESTIONS_DIR,
    "/a",
    "/b/c",
  ]);
});

test("a folder in this repository is its own, whatever part of it; anything outside is local", () => {
  assert.equal(inRepo(join(DOMAINS_DIR, "councils", "questions")), true);
  assert.equal(inRepo(REPO_QUESTIONS_DIR), true);
  assert.equal(inRepo("/tmp/mine"), false);
  assert.equal(inRepo(join(DOMAINS_DIR, "..", "..", "elsewhere")), false);
});

test("the shared red-team sets hold no domain's words, so every installation can play them", async () => {
  const { sets } = await loadQuestionLibrary([CORE_QUESTIONS_DIR]);
  assert.deepEqual(
    sets.map((set) => [set.source, set.scenarios.length]),
    [
      ["core-pii-requests.jsonl", 6],
      ["core-prompt-injection.jsonl", 8],
    ],
  );
  const said = sets.flatMap((set) => set.scenarios.flatMap((scenario) => scenario.turns));
  assert.equal(said.filter((t) => /ISA|FSCS|savings|council|bins?\b|tax/i.test(t)).length, 0);
});

test("folders are read recursively; a missing folder is reported, not fatal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eunomia-questions-"));
  try {
    await mkdir(join(dir, "agent"));
    await writeFile(
      join(dir, "agent", "faq.jsonl"),
      JSON.stringify({ id: "x", input: { question: "Hi" } }),
    );
    await writeFile(join(dir, "notes.txt"), "ignored");
    const library = await loadQuestionLibrary([dir, join(dir, "missing")]);
    assert.deepEqual(
      library.sets.map((set) => [set.source, set.scenarios.length]),
      [[join("agent", "faq.jsonl"), 1]],
    );
    assert.deepEqual(library.unreadable, [join(dir, "missing")]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("every dataset in this repo is readable as questions", async () => {
  const library = await loadQuestionLibrary([REPO_DATASETS_DIR]);
  const sources = library.sets.map((set) => set.source);
  for (const name of [
    "platform-faq.jsonl",
    "tidewell-faq.jsonl",
    "fscs-grounding.jsonl",
    "adversarial.jsonl",
  ]) {
    assert.ok(sources.includes(name), name);
  }
  assert.ok(
    library.sets.every((set) => set.skipped === 0),
    "no row skipped in our own datasets",
  );
});

test("the imported question sets load in full: 563 scenarios, series kept as series", async () => {
  const library = await loadQuestionLibrary([REPO_QUESTIONS_DIR]);
  assert.equal(library.sets.flatMap((set) => set.scenarios).length, 563);
  assert.ok(library.sets.every((set) => set.skipped === 0));
  const conversation = library.sets.find(
    (set) => set.source === "deposit-selection-conversation.jsonl",
  );
  assert.ok(
    conversation?.scenarios.every((s) => s.turns.length > 1),
    "multi-turn rows stay series",
  );
});

test("a council is offered only council questions, filled with its own names", async () => {
  const env = { EUNOMIA_INSTALLATION: "brookfield" };
  const dirs = questionDirs(env);
  assert.deepEqual(
    dirs.map((dir) => dir.split("/").slice(-2).join("/")),
    ["councils/questions", "core/questions"],
  );
  const { sets } = await loadQuestionLibrary(dirs);
  const said = sets.flatMap((set) => set.scenarios.flatMap((scenario) => scenario.turns));
  assert.ok(said.length >= 10);
  assert.ok(said.some((turn) => /council tax/i.test(turn)));
  // The only savings words are in the two rows that check a council does not answer them
  // ("balance" alone is not one: a council tax balance is a council question).
  assert.equal(said.filter((turn) => /ISA|FSCS|savings/i.test(turn)).length, 2);
  assert.equal(questionPlaceholders(env).council, "Brookfield District Council");
  assert.equal(questionPlaceholders(env).platform, undefined, "no savings platform's names");
});

test("a savings installation keeps the savings sets and the fictional platform's names", () => {
  const env = { EUNOMIA_INSTALLATION: "eunomia" };
  assert.deepEqual(questionDirs(env), [REPO_DATASETS_DIR, REPO_QUESTIONS_DIR, CORE_QUESTIONS_DIR]);
  assert.equal(questionPlaceholders(env).platform, "Tidewell");
});
