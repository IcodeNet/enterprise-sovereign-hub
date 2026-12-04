import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { offeredThemes, themeBootScript, THEME_STORAGE_KEY } from "./theme";

/** Runs the boot script the way the browser does, and says which theme it set. */
function boot(offered: string[] | undefined, stored: string | null, storageThrows = false) {
  const dataset: { theme?: string } = {};
  vm.runInNewContext(themeBootScript(offered), {
    document: { documentElement: { dataset } },
    localStorage: {
      getItem(key: string) {
        if (storageThrows) throw new Error("denied");
        return key === THEME_STORAGE_KEY ? stored : null;
      },
    },
  });
  return dataset.theme;
}

const names = (list?: string[]) => offeredThemes(list).map((theme) => theme.name);

test("the switch offers the platform's themes, or every theme when the list says nothing", () => {
  assert.deepEqual(names(["classic"]), ["classic"]);
  assert.deepEqual(names(["classic", "teal"]), ["classic", "teal"]);
  assert.deepEqual(names(undefined), ["classic", "teal"]);
  assert.deepEqual(names([]), ["classic", "teal"]);
  assert.deepEqual(names(["unknown"]), ["classic", "teal"]);
});

test("a saved theme is applied before first paint when the platform offers it", () => {
  assert.equal(boot(["classic", "teal"], "teal"), "teal");
  assert.equal(boot(undefined, "teal"), "teal");
});

test("a saved theme the platform does not offer is ignored", () => {
  assert.equal(boot(["classic"], "teal"), undefined);
  assert.equal(boot(["classic", "teal"], "unknown"), undefined);
});

test("a platform without the default theme starts on the first it offers, storage or not", () => {
  assert.equal(boot(["teal"], null), "teal");
  assert.equal(boot(["teal"], null, true), "teal");
  assert.equal(boot(["classic", "teal"], null, true), undefined);
});
