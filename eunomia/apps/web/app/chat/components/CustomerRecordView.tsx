import { useState } from "react";
import { useCustomerRecord } from "../hooks/useCustomerRecord";
import {
  conversationLine,
  conversationsShown,
  handoffLine,
  unavailableNotice,
  versionLine,
} from "../model/customer-record";
import type { GoalsFeature } from "../model/goals-feature";
import styles from "../page.module.css";

type Props = {
  token: string;
  /** Changes after each turn, so an open record is read again. */
  refreshKey: string;
  /** The domain's one-line goal summary, after each version's dates. */
  goalSummary?: GoalsFeature["summary"];
};

/**
 * The customer record (owner ask 2026-11-04), developer view only: the goal
 * and its earlier versions, the conversations the server keeps, and any
 * request to hand the customer to a person. Read only while it is open.
 */
export function CustomerRecordView({ token, refreshKey, goalSummary }: Props) {
  const [open, setOpen] = useState(false);
  const { record, error, loading } = useCustomerRecord(token, open, refreshKey);
  const notice = record ? unavailableNotice(record) : null;
  const shown = record ? conversationsShown(record) : null;

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="customer-record"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Customer record{record ? `: ${record.customerId}` : ""}
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {notice ? <p className={styles.errorText}>{notice}</p> : null}
      {record ? (
        <div className={styles.recordBody}>
          <h4 className={styles.recordHeading}>Goal</h4>
          {record.goal.versions.length === 0 ? (
            <p className={styles.eventsEmptyState}>No goal set.</p>
          ) : (
            <ol className={styles.recordList} data-testid="record-goal-versions">
              {record.goal.versions.map((goal) => (
                <li key={`${goal.goalId}-${goal.version}`} data-current={goal.validTo === null}>
                  {versionLine(goal, goalSummary?.(goal))}
                </li>
              ))}
            </ol>
          )}

          <h4 className={styles.recordHeading}>Conversations</h4>
          {record.conversations.length === 0 ? (
            <p className={styles.eventsEmptyState}>No conversations kept yet.</p>
          ) : (
            <ul className={styles.recordList} data-testid="record-conversations">
              {record.conversations.map((conversation) => (
                <li key={conversation.conversationId}>
                  <details>
                    <summary>{conversationLine(conversation)}</summary>
                    <ol className={styles.recordTurns}>
                      {conversation.turns.map((turn) => (
                        <li key={turn.turnNumber}>
                          <p>
                            <strong>Customer:</strong> {turn.userMessage}
                          </p>
                          <p>
                            <strong>Eunomia:</strong> {turn.reply}
                          </p>
                          <small className={styles.eventMetaText}>
                            {turn.intent}
                            {turn.toolCalled ? ` · ${turn.toolCalled}` : ""} · traceId:{" "}
                            {turn.traceId}
                          </small>
                        </li>
                      ))}
                    </ol>
                  </details>
                </li>
              ))}
            </ul>
          )}
          {shown ? <p className={styles.metaText}>{shown}</p> : null}

          <h4 className={styles.recordHeading}>Handed to a person</h4>
          {record.handoffs.length === 0 ? (
            <p className={styles.eventsEmptyState}>No handoff requests.</p>
          ) : (
            <ul className={styles.recordList} data-testid="record-handoffs">
              {record.handoffs.map((handoff) => (
                <li key={handoff.handoffId}>
                  {handoffLine(handoff)}
                  <br />
                  <small className={styles.eventMetaText}>“{handoff.message}”</small>
                </li>
              ))}
            </ul>
          )}
          <p className={styles.metaText}>
            A portfolio sketch is not kept on the record: it is in the trace of the turn that showed
            it.
          </p>
        </div>
      ) : null}
    </details>
  );
}
