import tokens from "@eunomia/design-tokens/tokens.json";
import type { ThemeView } from "./theme";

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

export type PlatformLogo = { viewBox: [number, number, number, number]; shapes: LogoShape[] };

const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/;
const finite = (...values: unknown[]) =>
  values.every((value) => typeof value === "number" && Number.isFinite(value));

/**
 * The logo's shapes the web app will draw: the API has checked them, but a
 * shape that is not a known kind with numbers (or path commands) only is
 * still dropped here, the same belt and braces as themeCss.
 */
export function drawableShapes(logo: PlatformLogo): LogoShape[] {
  return logo.shapes.filter((shape) => {
    if (shape.paint !== "ink" && shape.paint !== "accent") return false;
    switch (shape.shape) {
      case "rect":
        return finite(shape.x, shape.y, shape.width, shape.height, shape.rx ?? 0);
      case "circle":
        return finite(shape.cx, shape.cy, shape.r);
      case "path":
        return typeof shape.d === "string" && PATH_DATA.test(shape.d);
      default:
        return false;
    }
  });
}

const HEX_COLOUR = /^#[0-9a-f]{3,8}$/i;
function svgElement(shape: LogoShape, fill: string): string {
  switch (shape.shape) {
    case "rect":
      return `<rect x="${shape.x}" y="${shape.y}" width="${shape.width}" height="${shape.height}" rx="${shape.rx ?? 0}" fill="${fill}"/>`;
    case "circle":
      return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}" fill="${fill}"/>`;
    case "path":
      return `<path d="${shape.d}" fill="${fill}"/>`;
  }
}

/**
 * The platform's mark as a browser-tab icon, or null when there is nothing
 * that can be drawn. A tab icon cannot read the page's CSS variables, so its
 * two colours are worked out here: the platform's own, else the base theme's.
 */
export function logoIconHref(logo: PlatformLogo, theme: ThemeView): string | null {
  const shapes = drawableShapes(logo);
  if (shapes.length === 0 || !logo.viewBox.every(Number.isFinite)) return null;
  const base = (tokens.themes as Record<string, { color: Record<string, string> }>)[
    theme.defaultTheme
  ]?.color;
  const overrides = theme.overrides[theme.defaultTheme] ?? {};
  const colour = (variable: string, token: string) => {
    const own = overrides[variable];
    return own && HEX_COLOUR.test(own) ? own : (base?.[token] ?? "#000000");
  };
  const paint = {
    ink: colour("--eunomia-color-logo-ink", "logoInk"),
    accent: colour("--eunomia-color-logo-accent", "logoAccent"),
  };
  const body = shapes.map((shape) => svgElement(shape, paint[shape.paint])).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${logo.viewBox.join(" ")}">${body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
