export type ThemeGroups = Record<string, Record<string, string>>;
export interface Tokens {
  meta: { defaultTheme: string } & Record<string, unknown>;
  themes: Record<string, ThemeGroups>;
}
/** A platform's theme file: overrides by theme name, then group, then token. */
export interface PlatformTheme {
  themes?: Record<string, ThemeGroups>;
}
export interface ThemeCheck {
  passed: boolean;
  errors: string[];
  /** The base themes with the overrides that were valid applied. */
  themes: Record<string, ThemeGroups>;
}
export function luminance(hex: string): number;
export function contrast(a: string, b: string): number;
export const CONTRAST_PAIRS: Array<[string, string, number]>;
export function checkPlatformTheme(
  tokens: Tokens,
  overrides: PlatformTheme | null | undefined,
): ThemeCheck;
