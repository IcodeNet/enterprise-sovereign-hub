type Props = { size: number; className?: string };

/**
 * The "ledger E": an E drawn as three ledger lines. The short middle line is
 * topped up by the steel block, the agent closing a cash shortfall. Drawn
 * inline so its colours come from the active theme's logo tokens; an <img> of
 * the SVG file could not read CSS variables.
 */
export function EunomiaLogo({ size, className }: Props) {
  const ink = { fill: "var(--eunomia-color-logo-ink)" };

  return (
    <svg
      viewBox="-4 -6 96 96"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="0" y="0" width="16" height="84" style={ink} />
      <rect x="0" y="0" width="88" height="16" style={ink} />
      <rect x="0" y="34" width="56" height="16" style={ink} />
      <rect x="0" y="68" width="88" height="16" style={ink} />
      <rect
        x="65"
        y="34"
        width="23"
        height="16"
        style={{ fill: "var(--eunomia-color-logo-accent)" }}
      />
    </svg>
  );
}
