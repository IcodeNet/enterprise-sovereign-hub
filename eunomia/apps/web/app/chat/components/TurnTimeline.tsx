import styles from "../page.module.css";
import {
  buildWaterfall,
  formatMs,
  llmCallLabel,
  summarizeLlmCalls,
  type TurnProgressCard,
} from "../model/turn-progress";

/** What actually ran for one turn: per-stage timing and every live-model request. */
const BAR_THRESHOLD_MS = 10;

export function TurnTimeline({ card }: { card: TurnProgressCard }) {
  const telemetry = card.telemetry;
  if (!telemetry) return null;
  const rows = buildWaterfall(telemetry);
  const llm = summarizeLlmCalls(telemetry.llmCalls);
  const live = card.modelUsed?.mode === "online";
  /**
   * Bars are scaled to the slowest step, so on a 1 ms offline turn a 1 ms step
   * draws a full bar and looks slow. Below this threshold the numbers alone are
   * the honest view.
   */
  const tooFastToChart = rows.every((row) => (row.durationMs ?? 0) < BAR_THRESHOLD_MS);

  return (
    <div className={styles.timeline} data-testid="turn-timeline">
      <div className={styles.timelineChips}>
        <span className={styles.chip} data-tone={live ? "live" : "offline"}>
          {live ? `Live · ${card.modelUsed?.model ?? "model"}` : "Offline model"}
        </span>
        {card.intent ? <span className={styles.chip}>intent: {card.intent}</span> : null}
        {card.classifier ? (
          <span className={styles.chip}>classified by {card.classifier}</span>
        ) : null}
        <span className={styles.chip} data-testid="turn-total-latency">
          total {formatMs(telemetry.latencyMs)}
        </span>
      </div>

      <h4 className={styles.timelineHeading}>Pipeline timing</h4>
      <ul className={styles.waterfall} data-testid="turn-waterfall">
        {rows.map((row) => (
          <li key={row.stage} className={styles.waterfallRow} data-status={row.status}>
            <span className={styles.waterfallLabel}>{row.label}</span>
            {tooFastToChart ? (
              <span aria-hidden="true" />
            ) : (
              <span className={styles.waterfallTrack} aria-hidden="true">
                <span className={styles.waterfallBar} style={{ width: `${row.widthPct}%` }} />
              </span>
            )}
            <span className={styles.waterfallValue}>
              {row.status === "skipped" ? "skipped" : formatMs(row.durationMs)}
            </span>
          </li>
        ))}
      </ul>
      <p className={styles.timelineNote}>
        {tooFastToChart
          ? `Every step took under ${BAR_THRESHOLD_MS} ms, so bars are hidden.`
          : "Bars are scaled to the slowest step."}
      </p>

      <h4 className={styles.timelineHeading}>Live model calls</h4>
      {telemetry.llmCalls.length === 0 ? (
        <p className={styles.timelineNote} data-testid="turn-no-llm">
          No live model was called. The regex classifier and the offline reply handled this turn.
        </p>
      ) : (
        <>
          <p className={styles.timelineNote} data-testid="turn-llm-summary">
            {llm.calls} call{llm.calls === 1 ? "" : "s"}
            {llm.failed > 0 ? `, ${llm.failed} failed` : ""} · {llm.tokensIn} in / {llm.tokensOut}{" "}
            out tokens · {formatMs(llm.totalMs)}
          </p>
          <ul className={styles.llmList} data-testid="turn-llm-calls">
            {telemetry.llmCalls.map((call, index) => (
              <li
                key={`${call.purpose}-${call.model}-${index}`}
                className={styles.llmCall}
                data-status={call.status}
              >
                <strong>{llmCallLabel(call)}</strong>
                <span>
                  {call.status === "ok" ? "ok" : `failed: ${call.error ?? "error"}`} ·{" "}
                  {formatMs(call.durationMs)}
                  {call.attempts > 1 ? ` · ${call.attempts} attempts` : ""}
                </span>
                <span>
                  {call.tokensIn === null
                    ? "tokens n/a"
                    : `${call.tokensIn} in / ${call.tokensOut ?? 0} out`}
                  {call.confidence === null ? "" : ` · confidence ${call.confidence.toFixed(2)}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {telemetry.consent ? (
        <>
          <h4 className={styles.timelineHeading}>Consent recorded</h4>
          <p className={styles.timelineNote} data-testid="turn-consent">
            {telemetry.consent.version} · {telemetry.consent.riskProfile} · ISA{" "}
            {telemetry.consent.includeIsa ? "included" : "excluded"} ·{" "}
            {new Date(telemetry.consent.recordedAt).toLocaleTimeString("en-GB")} · id{" "}
            {telemetry.consent.consentId.slice(0, 8)}
          </p>
        </>
      ) : null}
    </div>
  );
}
