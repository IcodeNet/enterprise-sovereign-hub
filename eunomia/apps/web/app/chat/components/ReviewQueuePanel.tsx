import { useEffect, useReducer, useState } from "react";
import { useDevReviewQueue } from "../hooks/useDevReviewQueue";
import {
  decisionReducer,
  initialDecisionState,
  sendReviewDecision,
  stopBeforeSend,
  type ViewerCheck,
} from "../model/review-decision";
import {
  approvalRows,
  approvalsSummary,
  challengeRows,
  challengesSummary,
  confirmQuestion,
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

type Props = {
  /** The token the panel sends with (on /admin with sign-in on, the fixed word the web server swaps for the session). */
  token: string;
  /** Who the panel acts for; a staged decision belongs to this person. Defaults to the token. */
  viewer?: string;
  /** Reads who is signed in now, just before a decision is sent. Without it, nothing is re-read. */
  checkViewer?: () => Promise<ViewerCheck>;
};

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
                actions.onAsk?.({
                  kind: "approval",
                  id: item.approvalId,
                  reference: item.reference,
                  customerId: item.customerId,
                  decision: "approved",
                })
              }
            >
              Approve
            </button>{" "}
            <button
              type="button"
              className="eu-button"
              onClick={() =>
                actions.onAsk?.({
                  kind: "approval",
                  id: item.approvalId,
                  reference: item.reference,
                  customerId: item.customerId,
                  decision: "rejected",
                })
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
                onClick={() =>
                  actions.onAsk?.({
                    kind: "challenge",
                    id: item.challengeId,
                    reference: item.reference,
                    customerId: item.customerId,
                    status,
                  })
                }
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
 * The reviewer queue (E09, issue #10; doc 23, section 3, item 5), drawn on the
 * staff page /admin, which production serves too (item 9; the owner's decision,
 * 24 December 2026). Reviewers only; a customer is told so and sees nothing
 * of the queue. Read each time it is opened, and again after each decision.
 */
export function ReviewQueuePanel({ token, viewer = token, checkViewer }: Props) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [decision, dispatch] = useReducer(decisionReducer, viewer, initialDecisionState);
  const { view, error, loading } = useDevReviewQueue(token, open, refresh);
  const { asking, sending, notice } = decision;

  // A changed viewer drops a half-made decision and its message: they were another person's.
  useEffect(() => dispatch({ type: "viewer", viewer }), [viewer]);

  async function send() {
    if (!asking || !token || sending) return;
    const openedBy = decision.viewer;
    dispatch({ type: "send" });
    /*
     * Read the session again first: if someone else signed in (or the person
     * signed out) since the decision was opened, it is dropped, not sent.
     */
    if (checkViewer) {
      const stop = stopBeforeSend(openedBy, await checkViewer());
      if (stop) {
        dispatch(stop);
        setRefresh((n) => n + 1);
        return;
      }
    }
    // Never throws: a time-out or a lost connection comes back as a message too.
    const message = await sendReviewDecision(asking, token);
    // The reducer drops an answer meant for an earlier viewer, so the next person never sees it.
    dispatch({ type: "answered", viewer: openedBy, notice: message });
    setRefresh((n) => n + 1);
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
      {notice ? (
        <p className={styles.metaText} role="status" data-testid="review-queue-notice">
          {notice}
        </p>
      ) : null}
      {view ? (
        <ReviewQueueList
          view={view}
          actions={{
            onAsk: (next) => dispatch({ type: "ask", decision: next }),
            asking,
            onConfirm: () => void send(),
            onCancel: () => dispatch({ type: "cancel" }),
            sending,
          }}
        />
      ) : null}
    </details>
  );
}
