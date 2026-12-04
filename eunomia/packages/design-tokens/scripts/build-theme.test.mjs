import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");

async function read(path) {
  return readFile(resolve(root, path), "utf8");
}

async function build() {
  await execFileAsync("node", ["./scripts/build-theme.mjs"], { cwd: root });
  return { tokens: JSON.parse(await read("tokens.json")), css: await read("dist/theme.css") };
}

/** Every "group.key" a theme defines, sorted, so two themes can be compared. */
function keysOf(theme) {
  return Object.entries(theme)
    .flatMap(([group, values]) => Object.keys(values).map((key) => `${group}.${key}`))
    .sort();
}

/** The CSS block for one theme, from its selector to the closing brace. */
function blockFor(css, name) {
  const start = css.indexOf(`[data-theme="${name}"] {`);
  assert.notEqual(start, -1, `no block for theme ${name}`);
  return css.slice(start, css.indexOf("}", start));
}

test("every token of every theme becomes a CSS variable in that theme's block", async () => {
  const { tokens, css } = await build();

  for (const [name, theme] of Object.entries(tokens.themes)) {
    const block = blockFor(css, name);
    for (const [group, values] of Object.entries(theme)) {
      if (group === "scheme") continue;
      for (const [key, value] of Object.entries(values)) {
        const variable = `--eunomia-${group}-${key.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`)}`;
        assert.ok(block.includes(`${variable}: ${value};`), `${name}: ${variable} missing`);
      }
    }
    assert.ok(block.includes(`color-scheme: ${theme.scheme.colorScheme};`));
  }
});

test("the default theme also styles :root, so the page is themed before any script runs", async () => {
  const { tokens, css } = await build();
  assert.ok(css.includes(`:root,\n[data-theme="${tokens.meta.defaultTheme}"] {`));
});

test("both themes define the same tokens, so switching never leaves a variable unset", async () => {
  const { tokens } = await build();
  const [first, ...rest] = Object.values(tokens.themes);
  for (const theme of rest) assert.deepEqual(keysOf(theme), keysOf(first));
});

test("the shared controls use only variables every theme defines", async () => {
  const { tokens, css } = await build();
  const controls = await read("controls.css");
  const used = [...new Set(controls.match(/--eunomia-[a-z-]+/g))];
  assert.ok(used.length > 0);
  for (const name of Object.keys(tokens.themes)) {
    const block = blockFor(css, name);
    for (const variable of used)
      assert.ok(block.includes(`${variable}:`), `${name}: ${variable} unset`);
  }
});
