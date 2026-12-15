/**
 * Test helper: plays a scored dataset the way the web page does, now that the
 * API answers at once (issue #41). Asks for the play, checks it was accepted
 * (202), then reads the progress route until the play is done and returns its
 * results, the same shape the play used to answer with.
 */
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

export async function playAndWait<T = Record<string, unknown>>(
  app: FastifyInstance,
  experimentId: string,
  runId: string,
  payload: object,
  token = "demo-customer-001",
): Promise<T> {
  const headers = { authorization: `Bearer ${token}` };
  const base = `/v1/dev/experiments/${experimentId}/runs/${runId}`;
  const started = await app.inject({ method: "POST", url: `${base}/sets`, headers, payload });
  assert.equal(started.statusCode, 202, started.body);
  // Look every 10 ms for up to 60 seconds (6,000 looks): a scored play in tests takes well under a second.
  for (let look = 0; look < 6000; look++) {
    const read = await app.inject({ method: "GET", url: `${base}/progress`, headers });
    const progress = read.json() as { status: string; result?: T; error?: string };
    if (progress.status === "done") return progress.result as T;
    assert.equal(
      progress.status,
      "running",
      `the play ended as ${progress.status}: ${progress.error}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the play did not finish");
}
