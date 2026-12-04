import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tokensPath = resolve(root, "tokens.json");
const outputPath = resolve(root, "dist/theme.css");

const tokens = JSON.parse(await readFile(tokensPath, "utf8"));

/** "surfaceMuted" -> "surface-muted", so `color.surfaceMuted` becomes `--eunomia-color-surface-muted`. */
function kebab(name) {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * One block per theme, selected by `data-theme` on <html>. The default theme
 * also owns `:root`, so the page is styled before any script runs. Every token
 * becomes a CSS variable, so adding one to tokens.json needs no change here.
 */
function themeBlock(name, theme) {
  const selector =
    name === tokens.meta.defaultTheme ? `:root,\n[data-theme="${name}"]` : `[data-theme="${name}"]`;
  const declarations = Object.entries(theme).flatMap(([group, values]) =>
    Object.entries(values).map(([key, value]) =>
      group === "scheme"
        ? `  color-scheme: ${value};`
        : `  --eunomia-${group}-${kebab(key)}: ${value};`,
    ),
  );
  return `${selector} {\n${declarations.join("\n")}\n}\n`;
}

const css = Object.entries(tokens.themes)
  .map(([name, theme]) => themeBlock(name, theme))
  .join("\n");

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, css, "utf8");
