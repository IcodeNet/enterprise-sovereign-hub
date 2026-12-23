import { useEffect, useRef, useState } from "react";
import { useDevReviewQueue } from "../hooks/useDevReviewQueue";
import { authHeaders, ROUTES } from "../model/api";
import {
  approvalRows,
  approvalsSummary,
  challengeRows,
  challengesSummary,
  confirmQuestion,
  decisionErrorMessage,
  decisionRequest,
  nextChallengeStatuses,
  REVIEW_QUEUE_INVENTORY_URL,
  statusMoveLabel,
  type Decision,
  type QueuedApproval,
  type QueuedChallenge,
  type ReviewQueueView,
  type Row,
} from "../model/review-queue";
import styles from "../page.module.css";

type Props = { token: string };

type Actions = {
  /** Asks to make a decision; the panel then asks the reviewer to confirm it. */
  onAsk?: (decision: Decision) => void;
  /** The decision waiting for the reviewer's confirmation, if any. */
  asking?: Decision | null;
  onConfirm?: () => void;
  onCancel?: () => void;
  sending?: boolean;
};

function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className={styles.settingsList}>
      {rows.map((row) => (
        <div key={row.id}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const sameDecision = (a: Decision | null | undefined, id: string) => a?.id === id;

/** The question asked before a decision is sent, with its two answers. */
function Confirm({ decision, actions }: { decision: Decision; actions: Actions }) {
  return (
    <div role="group" aria-label="Confirm the decision" data-testid="review-queue-confirm">
      <p className={styles.metaText}>{confirmQuestion(decision)}</p>
      <button
        type="button"
        className="eu-button"
        data-variant="primary"
        disabled={actions.sending}
        onClick={actions.onConfirm}
      >
        Yes, send it
      </button>{" "}
      <button
        type="button"
        className="eu-button"
        disabled={actions.sending}
        onClick={actions.onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

function ApprovalItem({ item, actions }: { item: QueuedApproval; actions: Actions }) {
  const asking = sameDecision(actions.asking, item.approvalId) ? actions.asking : null;
  return (
    <li data-testid={`review-approval-${item.approvalId}`}>
      <strong>Approval, reference {item.reference}</strong>
      <Rows rows={approvalRows(item)} />
      {actions.onAsk ? (
        asking ? (
          <Confirm decision={asking} actions={actions} />
        ) : (
          <div role="group" aria-label={`Decide approval ${item.reference}`}>
            <button
              type="button"
              className="eu-button"
              onClick={() =>
                actions.onAsk?.({ kind: "approval", id: item.approvalId, decision: "approved" })
              }
            >
              Approve
            </button>{" "}
            <button
              type="button"
              className="eu-button"
              onClick={() =>
                actions.onAsk?.({ kind: "approval", id: item.approvalId, decision: "rejected" })
              }
            >
              Reject
            </button>
          </div>
        )
      ) : null}
    </li>
  );
}

function ChallengeItem({ item, actions }: { item: QueuedChallenge; actions: Actions }) {
  const asking = sameDecision(actions.asking, item.challengeId) ? actions.asking : null;
  return (
    <li data-testid={`review-challenge-${item.challengeId}`}>
      <strong>Challenge {item.reference}</strong>
      <Rows rows={challengeRows(item)} />
      {actions.onAsk ? (
        asking ? (
          <Confirm decision={asking} actions={actions} />
        ) : (
          <div role="group" aria-label={`Change challenge ${item.reference}`}>
            {nextChallengeStatuses(item.status).map((status) => (
              <button
                key={status}
                type="button"
                className="eu-button"
                onClick={() => actions.onAsk?.({ kind: "challenge", id: item.challengeId, status })}
              >
                {statusMoveLabel(status)}
              </button>
            ))}
          </div>
        )
      ) : null}
    </li>
  );
}

/** The two lists in words. Exported on its own so it can be tested without a fetch. */
export function ReviewQueueList({
  view,
  actions = {},
}: {
  view: ReviewQueueView;
  actions?: Actions;
}) {
  return (
    <div className={styles.recordBody} data-testid="review-queue-values">
      <p className={styles.metaText}>
        What waits for a reviewer: approvals (a request the assistant may not run until a reviewer
        approves it) and challenges (a customer&apos;s dispute of a reply) not yet closed. Each
        decision asks you to confirm it first, and the server checks that you are a reviewer; see
        the{" "}
        <a href={REVIEW_QUEUE_INVENTORY_URL} target="_blank" rel="noreferrer">
          E09 inventory, section 1.1
        </a>
        .
      </p>
      <section aria-labelledby="review-queue-approvals" className={styles.recordBody}>
        <h4 id="review-queue-approvals" className={styles.recordHeading}>
          Approvals waiting for a decision
        </h4>
        <p className={styles.metaText} role="status" data-testid="review-queue-approvals-summary">
          {approvalsSummary(view)}
        </p>
        {view.approvals.items.length > 0 ? (
          <ul className={styles.recordList} aria-label="Approvals waiting for a decision">
            {view.approvals.items.map((item) => (
              <ApprovalItem key={item.approvalId} item={item} actions={actions} />
            ))}
          </ul>
        ) : null}
      </section>
      <section aria-labelledby="review-queue-challenges" className={styles.recordBody}>
        <h4 id="review-queue-challenges" className={styles.recordHeading}>
          Open challenges
        </h4>
        <p className={styles.metaText} role="status" data-testid="review-queue-challenges-summary">
          {challengesSummary(view)}
        </p>
        {view.challenges.items.length > 0 ? (
          <ul className={styles.recordList} aria-label="Open challenges">
            {view.challenges.items.map((item) => (
              <ChallengeItem key={item.challengeId} item={item} actions={actions} />
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

/**
 * The reviewer queue, developer view only (E09, issue #10; doc 23, section 3,
 * item 5). Reviewers only; a customer is told so and sees nothing of the
 * queue. Read each time it is opened, and again after each decision.
 */
export function ReviewQueuePanel({ token }: Props) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [asking, setAsking] = useState<Decision | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { view, error, loading } = useDevReviewQueue(token, open, refresh);

  const currentToken = useRef(token);

  // A changed token drops a half-made decision and its message: they were another person's.
  useEffect(() => {
    currentToken.current = token;
    setAsking(null);
    setNotice(null);
  }, [token]);

  async function send() {
    if (!asking || !token) return;
    const decision = asking;
    const request = decisionRequest(decision, ROUTES);
    setSending(true);
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: authHeaders(token, { "content-type": "application/json" }),
        body: request.body,
      });
      // An answer that arrives after the token changed is not shown to the new person.
      if (currentToken.current !== token) return;
      setNotice(
        response.ok
          ? "Sent. The list was read again."
          : decisionErrorMessage(response.status, decision.kind),
      );
    } catch {
      if (currentToken.current === token) setNotice(decisionErrorMessage(0, decision.kind));
    } finally {
      setSending(false);
      setAsking(null);
      setRefresh((n) => n + 1);
    }
  }

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="review-queue-panel"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Reviewer queue
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {notice && view ? (
        <p className={styles.metaText} role="status" data-testid="review-queue-notice">
          {notice}
        </p>
      ) : null}
      {view ? (
        <ReviewQueueList
          view={view}
          actions={{
            onAsk: (decision) => {
              setNotice(null);
              setAsking(decision);
            },
            asking,
            onConfirm: () => void send(),
            onCancel: () => setAsking(null),
            sending,
          }}
        />
      ) : null}
    </details>
  );
}
