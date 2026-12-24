import { useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import { eventKeys } from "../model/event-keys";
import { configuredLangfuseLinks, type LangfuseLinks } from "../model/langfuse-link";
import styles from "../page.module.css";
import type { TurnProgressCard } from "../model/turn-progress";
import type { GoalsFeature } from "../model/goals-feature";
import type { RealtimeEvent, StreamStatus } from "../model/types";
import { CustomerRecordView } from "./CustomerRecordView";
import { TurnProgressCardView } from "./TurnProgressCardView";

type Props = {
  token: string;
  streamStatus: StreamStatus;
  turnProgress: TurnProgressCard[];
  events: RealtimeEvent[];
  /** The selected turn (user message id), shared with the turn rail. */
  selectedTurnId?: string | null;
  onSelectTurn?: (messageId: string) => void;
  /** Developer-only links to Langfuse; null hides them (production). */
  langfuse?: LangfuseLinks | null;
  /** Changes after each turn or goal change, so an open customer record is read again. */
  recordRefreshKey?: string;
  /** The domain's one-line goal summary for the customer record; absent where there are no goals. */
  goalSummary?: GoalsFeature["summary"];
};

type TraceExportState = {
  status: "loading" | "ready" | "error";
  payload?: string;
  error?: string;
};

const CONNECTION_LABELS: Record<StreamStatus, string> = {
  connected: "Connected",
  retrying: "Retrying",
  "auth-failed": "Auth failed",
  waiting: "Waiting",
};

const EMPTY_FEED_COPY: Record<StreamStatus, string> = {
  "auth-failed": "Stream authentication failed.",
  retrying: "Waiting for first event while reconnecting...",
  connected: "Waiting for first event...",
  waiting: "Waiting for first event...",
};

/** "2026-11-01T16:09:57.415Z" -> "16:09:57"; the full timestamp stays in the tooltip. */
function clockTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? timestamp
    : date.toLocaleTimeString("en-GB", { hour12: false });
}

/** Right-hand pane: connection status, one card per request, and the live event feed. */
export function ObservabilityPane({
  token,
  streamStatus,
  turnProgress,
  events,
  selectedTurnId = null,
  onSelectTurn,
  langfuse = configuredLangfuseLinks,
  recordRefreshKey = "",
  goalSummary,
}: Props) {
  const [traceExports, setTraceExports] = useState<Record<string, TraceExportState>>({});
  const [open, setOpen] = useState(true);
  const keys = eventKeys(events);

  // On narrow screens the pane stacks under the chat, so start it collapsed;
  // the summary row (with the connection status) stays visible either way.
  useEffect(() => {
    if (window.matchMedia("(max-width: 1080px)").matches) setOpen(false);
  }, []);

  async function loadTraceExport(traceId: string): Promise<void> {
    setTraceExports((prev) => ({
      ...prev,
      [traceId]: { status: "loading" },
    }));

    try {
      const response = await fetch(ROUTES.trace(traceId), {
        headers: authHeaders(token, { Accept: "application/json" }),
      });
      const body = (await response.json()) as { trace?: unknown; error?: string };
      if (!response.ok || body.trace === undefined) {
        setTraceExports((prev) => ({
          ...prev,
          [traceId]: {
            status: "error",
            error: body.error ?? `Trace export failed (${response.status})`,
          },
        }));
        return;
      }

      setTraceExports((prev) => ({
        ...prev,
        [traceId]: {
          status: "ready",
          payload: JSON.stringify({ trace: body.trace }, null, 2),
        },
      }));
    } catch (error) {
      setTraceExports((prev) => ({
        ...prev,
        [traceId]: {
          status: "error",
          error: error instanceof Error ? error.message : "Trace export request failed",
        },
      }));
    }
  }

  return (
    <aside
      className={styles.eventsPanel}
      data-testid="observability-pane"
      aria-label="Request observability"
    >
      <details
        className={styles.eventsDisclosure}
        data-testid="observability-disclosure"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className={styles.eventsHeader}>
          <div>
            <p className={styles.sectionEyebrow}>Request telemetry</p>
            <h2 className={styles.eventsTitle}>Observability</h2>
          </div>
          <span className={styles.disclosureToggle} aria-hidden="true">
            <span className={styles.disclosureChevron} />
          </span>
          <p
            className={styles.eventsStatus}
            data-testid="observability-connection-status"
            data-status={streamStatus}
          >
            <span className={styles.connectionDot} aria-hidden="true" />
            Connection status: {CONNECTION_LABELS[streamStatus]}
          </p>
        </summary>
        <div className={styles.eventsBody}>
          {langfuse ? (
            <a
              className="eu-button"
              data-size="small"
              href={langfuse.projectUrl}
              target="_blank"
              rel="noreferrer"
              data-testid="open-langfuse"
            >
              Open Langfuse
            </a>
          ) : null}
          {/*
           * The staff panels (Installation, Policy Studio, Settings, partners and keys,
           * and the reviewer queue) moved to the staff page, /admin, which production serves too (E09, doc 23,
           * section 3, item 9). The customer record stays: it is the record of the
           * person signed in to this chat, read again after each turn.
           */}
          <a
            className="eu-button"
            data-size="small"
            href="/admin"
            target="_blank"
            rel="noreferrer"
            data-testid="open-staff-page"
          >
            Staff panels (opens /admin in a new tab)
          </a>
          <CustomerRecordView
            token={token}
            refreshKey={recordRefreshKey}
            goalSummary={goalSummary}
          />
          <h3 className={styles.eventsFeedTitle}>Turn progress</h3>
          {turnProgress.length === 0 ? (
            <p className={styles.eventsEmptyState} data-testid="progress-empty-state">
              No requests yet.
            </p>
          ) : (
            <ul className={styles.progressList} data-testid="progress-card-list">
              {turnProgress.map((card) => (
                <TurnProgressCardView
                  key={card.id}
                  card={card}
                  selected={card.messageId !== undefined && card.messageId === selectedTurnId}
                  onSelect={onSelectTurn}
                />
              ))}
            </ul>
          )}

          <h3 className={styles.eventsFeedTitle}>Live events feed</h3>
          <p className={styles.eventsSubtitle}>Latest 25 events for this customer.</p>
          {events.length === 0 ? (
            <p className={styles.eventsEmptyState} data-testid="observability-empty-state">
              {EMPTY_FEED_COPY[streamStatus]}
            </p>
          ) : null}
          <ul className={styles.eventList} data-testid="observability-event-list">
            {events.map((event, index) => {
              const traceId = event.traceId;
              const key = keys[index];
              return (
                <li key={key} className={styles.eventItem}>
                  <div className={styles.eventLine}>
                    <span className={styles.eventType}>{event.type}</span>
                    <time
                      className={styles.eventTime}
                      dateTime={event.timestamp}
                      title={event.timestamp}
                    >
                      {clockTime(event.timestamp)}
                    </time>
                  </div>
                  <small>{event.message}</small>
                  {traceId ? (
                    <div className={styles.traceExportRow}>
                      <small className={styles.eventMetaText}>traceId: {traceId}</small>
                      <button
                        className="eu-button"
                        data-size="small"
                        onClick={() => void loadTraceExport(traceId)}
                        disabled={traceExports[traceId]?.status === "loading"}
                      >
                        {traceExports[traceId]?.status === "loading"
                          ? "Loading trace..."
                          : "Load trace JSON"}
                      </button>
                      {langfuse ? (
                        <a
                          className="eu-button"
                          data-size="small"
                          href={langfuse.traceUrl(traceId)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open in Langfuse
                        </a>
                      ) : null}
                    </div>
                  ) : null}

                  {traceId && traceExports[traceId]?.status === "error" ? (
                    <small className={styles.traceExportError}>
                      Trace export failed: {traceExports[traceId]?.error}
                    </small>
                  ) : null}

                  {traceId && traceExports[traceId]?.status === "ready" ? (
                    <details className={styles.traceExportDetails}>
                      <summary>Trace JSON</summary>
                      <a
                        className={styles.traceExportDownload}
                        href={`data:application/json;charset=utf-8,${encodeURIComponent(
                          traceExports[traceId]?.payload ?? "",
                        )}`}
                        download={`trace-${traceId}.json`}
                      >
                        Download JSON
                      </a>
                      <pre className={styles.traceExportPayload}>
                        {traceExports[traceId]?.payload ?? ""}
                      </pre>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      </details>
    </aside>
  );
}
