/**
 * A platform's own logo (white-label step 4, owner 2026-11-06):
 * `clients/<id>/logo.json`, a mark drawn from a short list of shapes, for
 * example `{"viewBox": [0, 0, 96, 96], "shapes": [{"shape": "rect", "x": 0,
 * "y": 0, "width": 16, "height": 84, "paint": "ink"}]}`. Shapes, not an SVG
 * file: the web app draws them itself, so a logo can never carry a script,
 * a link or styles of its own, and each shape is painted with the theme's
 * logo colours ("ink" or "accent"), so the mark follows the theme switch and
 * the platform's theme. Checked before it is used; a logo that fails is not
 * shown (the built-in mark is), and the developer view's installation panel
 * says why. Read on each request, like the theme.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLIENTS_DIR, installationId, shownPath } from "../shared/installation-paths.js";

export type LogoPaint = "ink" | "accent";

export type LogoShape =
  | {
      shape: "rect";
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number;
      paint: LogoPaint;
    }
  | { shape: "circle"; cx: number; cy: number; r: number; paint: LogoPaint }
  | { shape: "path"; d: string; paint: LogoPaint };

export interface PlatformLogo {
  viewBox: [number, number, number, number];
  shapes: LogoShape[];
}

export interface InstallationLogo {
  /** The logo file, from the repository root; null when the platform has none. */
  file: string | null;
  passed: boolean;
  errors: string[];
  /** The checked logo; null when the platform has none or it failed (the built-in mark is shown). */
  logo: PlatformLogo | null;
}

/** Enough for any flat mark; a longer list is more likely a traced picture than a logo. */
const MAX_SHAPES = 32;
const MAX_PATH = 2000;
/** Path commands and numbers only: nothing that could close the attribute or reach a URL. */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/;

const NUMBERS: Record<LogoShape["shape"], { required: string[]; optional: string[] }> = {
  rect: { required: ["x", "y", "width", "height"], optional: ["rx"] },
  circle: { required: ["cx", "cy", "r"], optional: [] },
  path: { required: [], optional: [] },
};

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Every reason the logo cannot be used; empty when it can. */
export function checkPlatformLogo(file: unknown): string[] {
  if (typeof file !== "object" || file === null) return ["the logo must be a JSON object"];
  const { viewBox, shapes, ...rest } = file as Record<string, unknown>;
  const errors = Object.keys(rest)
    .filter((key) => !key.startsWith("_"))
    .map((key) => `unknown field "${key}"`);
  if (
    !Array.isArray(viewBox) ||
    viewBox.length !== 4 ||
    !viewBox.every(isNumber) ||
    viewBox[2] <= 0 ||
    viewBox[3] <= 0
  )
    errors.push("viewBox must be four numbers, with a positive width and height");
  if (!Array.isArray(shapes) || shapes.length === 0) {
    errors.push("shapes must list at least one shape");
    return errors;
  }
  if (shapes.length > MAX_SHAPES)
    errors.push(`at most ${MAX_SHAPES} shapes (found ${shapes.length})`);
  shapes.forEach((raw: unknown, index) => {
    const at = `shape ${index + 1}`;
    if (typeof raw !== "object" || raw === null) return void errors.push(`${at} is not an object`);
    const { shape, paint, ...fields } = raw as Record<string, unknown>;
    const spec = NUMBERS[shape as LogoShape["shape"]];
    if (!spec) return void errors.push(`${at}: shape must be rect, circle or path`);
    if (paint !== "ink" && paint !== "accent")
      errors.push(`${at}: paint must be "ink" or "accent"`);
    const allowed = new Set([
      ...spec.required,
      ...spec.optional,
      ...(shape === "path" ? ["d"] : []),
    ]);
    for (const key of Object.keys(fields))
      if (!allowed.has(key)) errors.push(`${at}: unknown field "${key}"`);
    for (const key of spec.required)
      if (!isNumber(fields[key])) errors.push(`${at}: ${key} must be a number`);
    for (const key of spec.optional)
      if (key in fields && !isNumber(fields[key])) errors.push(`${at}: ${key} must be a number`);
    if (shape === "path") {
      const d = fields.d;
      if (typeof d !== "string" || d.length === 0 || d.length > MAX_PATH || !PATH_DATA.test(d))
        errors.push(
          `${at}: d must be path commands and numbers only, at most ${MAX_PATH} characters`,
        );
    }
  });
  return errors;
}

export function installationLogo(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): InstallationLogo {
  const path = join(clientsDir, installationId(env), "logo.json");
  const shown = shownPath(path, resolve(clientsDir, ".."), env);
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return missing
      ? { file: null, passed: true, errors: [], logo: null }
      : { file: shown, passed: false, errors: [`${shown} is not valid JSON`], logo: null };
  }
  const errors = checkPlatformLogo(file);
  if (errors.length > 0) return { file: shown, passed: false, errors, logo: null };
  // Only the checked fields go on: notes ("_note") stay in the file.
  const { viewBox, shapes } = file as PlatformLogo;
  return { file: shown, passed: true, errors: [], logo: { viewBox, shapes } };
}
