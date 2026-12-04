import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { REPO_QUESTIONS_DIR } from "../dev/question-library.js";
import { registerDevQuestionRoutes, type QuestionSetView } from "./dev-questions.js";

async function appWith(enabled: boolean, dirs: string[]) {
  const app = Fastify();
  registerDevQuestionRoutes(app, enabled, () => dirs);
  await app.ready();
  return app;
}

const auth = { authorization: "Bearer demo-customer-001" };

test("the developer view gets every set, marked red or green, and no local folder paths", async () => {
  const local = await mkdtemp(join(tmpdir(), "eunomia-local-questions-"));
  try {
    await writeFile(
      join(local, "mine.jsonl"),
      JSON.stringify({ id: "m", input: { question: "Hi" } }),
    );
    const app = await appWith(true, [REPO_QUESTIONS_DIR, local, join(local, "missing")]);
    const response = await app.inject({ method: "GET", url: "/v1/dev/questions", headers: auth });
    assert.equal(response.statusCode, 200);
    const body = response.json() as { sets: QuestionSetView[]; unreadableFolders: number };
    const team = (source: string) => body.sets.find((set) => set.source === source)?.team;
    assert.equal(team("prompt-injection.jsonl"), "red");
    assert.equal(team("pii-leakage.jsonl"), "red");
    assert.equal(team("tone.jsonl"), "green");
    assert.deepEqual(
      body.sets.find((set) => set.source === "mine.jsonl"),
      {
        source: "mine.jsonl",
        origin: "local",
        team: "green",
        scenarios: [{ id: "m", turns: ["Hi"] }],
      },
    );
    assert.equal(body.unreadableFolders, 1);
    assert.equal(
      (response.json() as { placeholders: Record<string, string> }).placeholders.platform,
      "Tidewell",
    );
    assert.equal(
      response.body.includes(local),
      false,
      "no folder path from the developer's machine",
    );
    await app.close();
  } finally {
    await rm(local, { recursive: true, force: true });
  }
});

test("off wherever developer tools are off, and never without sign-in", async () => {
  const off = await appWith(false, [REPO_QUESTIONS_DIR]);
  assert.equal(
    (await off.inject({ method: "GET", url: "/v1/dev/questions", headers: auth })).statusCode,
    404,
  );
  await off.close();
  const on = await appWith(true, [REPO_QUESTIONS_DIR]);
  assert.equal((await on.inject({ method: "GET", url: "/v1/dev/questions" })).statusCode, 401);
  await on.close();
});
