import { useInstallationView } from "../model/installation";
import { drawableShapes, type LogoShape } from "../model/platform-logo";
import { EunomiaLogo } from "./EunomiaLogo";

type Props = { size: number; className?: string };

const PAINT = {
  ink: "var(--eunomia-color-logo-ink)",
  accent: "var(--eunomia-color-logo-accent)",
} as const;

function Shape({ shape }: { shape: LogoShape }) {
  const style = { fill: PAINT[shape.paint] };
  switch (shape.shape) {
    case "rect":
      return (
        <rect
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
          style={style}
        />
      );
    case "circle":
      return <circle cx={shape.cx} cy={shape.cy} r={shape.r} style={style} />;
    case "path":
      return <path d={shape.d} style={style} />;
  }
}

/**
 * The installation's mark (white-label step 4): the platform's own logo from
 * clients/<id>/logo.json, or the built-in mark when it has none. Drawn inline
 * like the built-in one, so it takes the theme's logo colours. Until the API
 * has answered it keeps the space empty, so one platform never flashes
 * another's mark.
 */
export function InstallationLogo({ size, className }: Props) {
  const { logo, loaded } = useInstallationView();
  if (loaded && !logo) return <EunomiaLogo size={size} className={className} />;
  return (
    <svg
      viewBox={logo ? logo.viewBox.join(" ") : "0 0 1 1"}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      data-testid="installation-logo"
      data-logo={logo ? "platform" : "loading"}
    >
      {logo
        ? drawableShapes(logo).map((shape, index) => <Shape key={index} shape={shape} />)
        : null}
    </svg>
  );
}
