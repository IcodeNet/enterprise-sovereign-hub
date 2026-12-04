import assert from "node:assert/strict";
import test from "node:test";
import { parseProcessTable, processesToStop } from "./dev-stop.mjs";

const table = parseProcessTable(`
  100     1 /bin/zsh
  200   100 node /x/pnpm dev
  300   200 node scripts/dev.mjs
  400   300 node /x/tsx/dist/cli.mjs watch src/server.ts
  410   400 node --require x src/server.ts
  500   300 node /x/next/dist/bin/next dev
  510   500 next-server (v15.5.29)
  900     1 node /other/e2e-server.js
`);

test("dev:stop stops the whole chain pnpm dev started, never the shell above it or anything else", () => {
  // The API (410) and the web (510) are listening.
  assert.deepEqual(
    processesToStop(table, [410, 510]).sort((a, b) => a - b),
    [300, 400, 410, 500, 510],
  );
});

test("a listener not started by pnpm dev is stopped on its own", () => {
  assert.deepEqual(processesToStop(table, [900]), [900]);
});
