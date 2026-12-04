# Eunomia design token flow

Source of truth:
- Figma Variables library: `eunomia-core` token set.

Sync path:
1. Designer updates a variable in Figma (for example `color.accent`).
2. The value is copied into `tokens.json` in this package.
3. `pnpm --filter @eunomia/design-tokens build` regenerates `dist/theme.css`. Every token becomes a
   variable named `--eunomia-<group>-<name>` (for example `color.surfaceMuted` becomes
   `--eunomia-color-surface-muted`), so adding a token to `tokens.json` needs no script change.
4. Web app imports `@eunomia/design-tokens/theme.css` and uses CSS variables.

Ownership:
- Design owns naming and semantic meaning in Figma.
- Engineering owns package publication and runtime wiring.

Verified propagation example in this repo:
- `--eunomia-color-accent` from `tokens.json` is generated into `dist/theme.css`.
- `apps/web/app/chat/page.module.css` reads that variable for buttons/badges.
- Running web tests and typecheck after token-package updates verifies the app still renders and compiles.

Theme: deep teal (dark), built around three teals (`canvas` #004a53, `surface` #013137,
`panel` #007480) with white text, an aqua accent and a gold highlight. Headings use the
`font.display` serif stack.

Contrast rules (also recorded in `tokens.json` under `meta.contrastRules`):
- Only `textPrimary` (white) may sit on `color.panel`.
- `textSubtle` is for placeholders, disabled states and decoration, never body copy.
- Every other text colour meets WCAG AA (4.5:1) on canvas, surface, surfaceRaised and surfaceMuted.
