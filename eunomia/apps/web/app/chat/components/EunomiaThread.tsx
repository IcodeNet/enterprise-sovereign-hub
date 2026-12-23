"use client";

import { useInstallationView } from "../model/installation";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type TextMessagePartComponent,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import styles from "../page.module.css";
import type { TurnProgressCard } from "../model/turn-progress";
import {
  FEEDBACK_REASONS,
  type ChatMessage,
  type FeedbackReason,
  type GivenConsent,
} from "../model/types";
import type { DemoProfile } from "../model/demo-profiles";
import { buildRailTurns, messageDomId } from "../model/turn-rail";
import { BarChart } from "./BarChart";
import { evidenceLabel } from "../model/evidence-label";
import { rowKey } from "../model/row-keys";
import { InstallationLogo } from "./InstallationLogo";
import { TurnRail } from "./TurnRail";
import { ConsentCard } from "./ConsentCard";
import { WriteCard } from "./WriteCard";
import type { WriteOutcome } from "../model/writes";
import type { GoalsFeature } from "../model/goals-feature";

type Props = {
  messages: ChatMessage[];
  profile?: DemoProfile;
  busy: boolean;
  /** Closed for maintenance: the input box is disabled; the banner says until when. */
  paused?: boolean;
  challengeBusy: string | null;
  onSend: (message: string) => Promise<void>;
  onHintClick: (prompt: string) => void;
  /** Sends a ticked consent from a consent card. */
  onConsent: (consent: GivenConsent) => void;
  /** Sends a press on a write's card (giving notice); without it no write card is shown. */
  onConfirmWrite?: (
    writeId: string,
    accountId: string,
    amountMinorUnits?: number,
  ) => Promise<WriteOutcome>;
  onRequestReview: (message: ChatMessage) => void;
  /** "Yes, note it" on an implicit goal suggestion: opens the goal card with it filled in. */
  onAcceptGoal?: (message: ChatMessage) => void;
  /** The domain's goal suggestion row; absent where the installation has no goals. */
  goalSuggestionRow?: GoalsFeature["SuggestionRow"];
  /** Thumbs up / down on a reply, and why a thumbs-down; for customers (roadmap 17b, 10). */
  onFeedback?: (message: ChatMessage, rating: "up" | "down", reason?: FeedbackReason) => void;
  /** Suggestion pills, shown directly above the composer. */
  suggestions?: ReactNode;
  /** The selected turn (user message id), shared with the observability pane. */
  selectedTurnId?: string | null;
  onSelectTurn?: (messageId: string) => void;
  /**
   * Told which question is at the top of the view as the chat is scrolled,
   * so the observability pane follows the turn being read (owner,
   * 2026-11-06). It never scrolls the chat itself.
   */
  onTurnInView?: (messageId: string) => void;
  /** Progress cards from the observability pane; the rail's hover card shows each turn's status. */
  turnProgress?: TurnProgressCard[];
  /** Developer tools (explanation, review request); off in the customer view. */
  devTools?: boolean;
};

const EMPTY_MESSAGE_MAP = new Map<string, ChatMessage>();
const EMPTY_PROGRESS: TurnProgressCard[] = [];
const MessageMapContext = createContext<ReadonlyMap<string, ChatMessage>>(EMPTY_MESSAGE_MAP);

const MessageText: TextMessagePartComponent = ({ text }) => (
  <p className={styles.messageText}>{text}</p>
);

function EunomiaMessage({
  busy,
  challengeBusy,
  onHintClick,
  onConsent,
  onConfirmWrite,
  onRequestReview,
  onFeedback,
  onAcceptGoal,
  goalSuggestionRow: GoalSuggestionRow,
  devTools = true,
}: Pick<
  Props,
  | "busy"
  | "challengeBusy"
  | "onHintClick"
  | "onConsent"
  | "onConfirmWrite"
  | "onRequestReview"
  | "onFeedback"
  | "onAcceptGoal"
  | "goalSuggestionRow"
  | "devTools"
>) {
  const messageId = useAuiState((state) => state.message.id);
  const message = useContext(MessageMapContext).get(messageId);
  const installation = useInstallationView();
  const { assistantName } = installation.branding;

  if (!message) return null;

  const challengeTraceId = message.challenge?.traceId;

  return (
    <MessagePrimitive.Root
      id={messageDomId(messageId)}
      className={styles.messageCard}
      data-message-role={message.role}
      data-testid="eunomia-message"
    >
      {message.role === "assistant" ? (
        <header className={styles.messageHeader}>
          <strong className={styles.messageRole}>{assistantName}</strong>
        </header>
      ) : null}

      <div className={styles.messageContent}>
        <MessagePrimitive.Parts components={{ Text: MessageText }} />
      </div>

      {message.toolResult ? (
        <section className={styles.toolResultCard} aria-label={message.toolResult.title}>
          <h3 className={styles.toolResultTitle}>{message.toolResult.title}</h3>
          {message.toolResult.chart ? <BarChart chart={message.toolResult.chart} /> : null}
          {message.toolResult.table ? (
            // Side by side in place of the list: the same facts, every figure also in the evidence rows.
            <table className={styles.toolResultTable}>
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  {message.toolResult.table.columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {message.toolResult.table.rows.map((row, rowIndex) => (
                  // Labels can repeat, so the position makes each key unique.
                  <tr key={rowKey(rowIndex, row.label)}>
                    <th scope="row">{row.label}</th>
                    {row.cells.map((cell, index) => (
                      <td key={index}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <dl className={styles.toolResultRows}>
              {message.toolResult.rows.map((row, rowIndex) => (
                // Labels repeat on purpose (one "Can" row per thing the assistant can do),
                // so the position makes each key unique.
                <div key={rowKey(rowIndex, row.label)} className={styles.toolResultRow}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {message.toolResult.evidence ? (
            // Roadmap item 3: the source comes only from the tool that produced these figures.
            <footer className={styles.toolResultSource} data-testid="evidence-source">
              <p
                title={devTools ? `Data version ${message.toolResult.evidence.version}` : undefined}
              >
                {evidenceLabel(message.toolResult.evidence, installation.locale)}
              </p>
              {message.toolResult.evidence.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </footer>
          ) : null}
        </section>
      ) : null}

      {message.consentRequest ? (
        <ConsentCard request={message.consentRequest} busy={busy} onConsent={onConsent} />
      ) : null}
      {message.writeRequest && onConfirmWrite ? (
        <WriteCard request={message.writeRequest} onConfirm={onConfirmWrite} />
      ) : null}
      {message.goalSuggestion && onAcceptGoal && GoalSuggestionRow ? (
        <GoalSuggestionRow
          sentence={message.goalSuggestion.sentence}
          onAccept={() => onAcceptGoal(message)}
        />
      ) : null}

      {message.hints && message.hints.length > 0 ? (
        <div className={styles.hintRow} data-testid="conversation-hints-row">
          {message.hints.map((hint) => (
            <button
              key={hint.id}
              type="button"
              onClick={() => onHintClick(hint.prompt)}
              disabled={busy}
              className="eu-chip"
              title={hint.prompt}
            >
              {hint.label}
            </button>
          ))}
        </div>
      ) : null}

      {/*
       * Evidence and the review request sit together in a quiet footer: the
       * answer stays the loudest thing, and the trace id is one click away for
       * anyone checking how the reply was produced.
       */}
      {/* The explanation is a developer tool; asking a person to check an answer is for customers too (17b). */}
      {(devTools && message.explanation) || challengeTraceId || message.traceId ? (
        <footer className={styles.messageFooter}>
          {devTools && message.explanation ? (
            <details className={styles.explanationCard}>
              <summary className={styles.explanationTitle}>Explanation</summary>
              <p>{message.explanation.summary}</p>
              <small>
                Source: {message.explanation.source.tool} · Policy: {message.explanation.policy.id}{" "}
                ({message.explanation.policy.version})
              </small>
              {message.explanation.evidence.length > 0 ? (
                <ul className={styles.evidenceList}>
                  {message.explanation.evidence.map((item, index) => (
                    <li key={`${index}-${item}`}>{item}</li>
                  ))}
                </ul>
              ) : null}
              {message.traceId ? (
                <small className={styles.metaText}>traceId: {message.traceId}</small>
              ) : null}
            </details>
          ) : null}

          {message.traceId && onFeedback ? (
            /*
             * Its own block, so the reasons wrap onto a line of their own under
             * the thumbs instead of squeezing the explanation into them (owner
             * report 2026-11-04: "Explanation" was drawn over "Helpful").
             */
            <div className={styles.feedbackArea}>
              <span
                className={styles.feedbackGroup}
                role="group"
                aria-label="Was this answer helpful?"
              >
                {(["up", "down"] as const).map((rating) => (
                  <button
                    key={rating}
                    type="button"
                    className="eu-chip"
                    aria-pressed={message.feedback === rating}
                    onClick={() => onFeedback(message, rating)}
                    data-testid={`feedback-${rating}`}
                  >
                    {rating === "up" ? "👍 Helpful" : "👎 Not helpful"}
                  </button>
                ))}
              </span>
              {message.feedback === "down" ? (
                <div
                  className={styles.feedbackReasons}
                  role="group"
                  aria-labelledby={`why-${message.id}`}
                >
                  <span id={`why-${message.id}`} className={styles.feedbackPrompt}>
                    What was wrong?
                  </span>
                  <span className={styles.feedbackGroup}>
                    {FEEDBACK_REASONS.map((reason) => (
                      <button
                        key={reason.value}
                        type="button"
                        className="eu-chip"
                        aria-pressed={message.feedbackReason === reason.value}
                        onClick={() => onFeedback(message, "down", reason.value)}
                        data-testid={`feedback-reason-${reason.value}`}
                      >
                        {reason.label}
                      </button>
                    ))}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {challengeTraceId ? (
            <button
              type="button"
              onClick={() => onRequestReview(message)}
              disabled={challengeBusy === challengeTraceId}
              className={`eu-button ${styles.challengeButton}`}
              data-variant="link"
            >
              {challengeBusy === challengeTraceId ? "Logging request…" : "Request human review"}
            </button>
          ) : null}
        </footer>
      ) : null}
    </MessagePrimitive.Root>
  );
}

export function EunomiaThread({
  messages,
  profile,
  busy,
  paused = false,
  challengeBusy,
  onSend,
  onHintClick,
  onConsent,
  onConfirmWrite,
  onRequestReview,
  onFeedback,
  onAcceptGoal,
  goalSuggestionRow,
  suggestions,
  selectedTurnId = null,
  onSelectTurn,
  onTurnInView,
  turnProgress = EMPTY_PROGRESS,
  devTools = true,
}: Props) {
  const installation = useInstallationView();
  const messageMap = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const railTurns = useMemo(() => buildRailTurns(messages, turnProgress), [messages, turnProgress]);
  // A turn picked elsewhere (an observability card) brings its question into view here.
  useEffect(() => {
    if (!selectedTurnId) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document
      .getElementById(messageDomId(selectedTurnId))
      ?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }, [selectedTurnId]);
  /**
   * The customer's questions in the upper part of the view: the first one
   * there is the turn being read. Questions only, so a long reply does not
   * count as a turn of its own.
   */
  const userMessageCount = messages.filter((message) => message.role === "user").length;
  useEffect(() => {
    if (!onTurnInView || typeof IntersectionObserver === "undefined") return;
    const questions = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-message-role="user"][id^="eunomia-message-"]',
      ),
    ];
    if (questions.length === 0) return;
    const visible = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        const first = questions.find((question) => visible.has(question));
        if (first) onTurnInView(first.id.replace(/^eunomia-message-/, ""));
      },
      { rootMargin: "0px 0px -55% 0px" },
    );
    for (const question of questions) observer.observe(question);
    return () => observer.disconnect();
  }, [onTurnInView, userMessageCount]);
  const convertMessage = useCallback(
    (message: ChatMessage): ThreadMessageLike => ({
      id: message.id,
      role: message.role,
      content: [{ type: "text", text: message.content }],
    }),
    [],
  );
  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n")
        .trim();

      if (!text) {
        throw new Error("Enter a message before sending.");
      }

      await onSend(text);
    },
    [onSend],
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    onNew,
    isRunning: busy,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MessageMapContext.Provider value={messageMap}>
        <section className={styles.conversationSection} data-testid="conversation-section">
          <h2 className={styles.srOnly}>Conversation</h2>
          <TurnRail turns={railTurns} selectedId={selectedTurnId} onSelect={onSelectTurn} />

          <ThreadPrimitive.Root className={styles.threadRoot}>
            <ThreadPrimitive.Viewport className={styles.threadViewport}>
              <div className={styles.threadMessages} data-empty={messages.length === 0}>
                {messages.length === 0 ? (
                  <div className={styles.emptyState} data-testid="eunomia-welcome">
                    <InstallationLogo size={56} className={styles.welcomeMark} />
                    <div>
                      <h3>
                        {profile
                          ? `Hello, ${profile.firstName}.`
                          : `Welcome to ${installation.branding.assistantName}.`}
                      </h3>
                      <p className={styles.welcomeTagline}>{installation.branding.tagline}</p>
                      <p>
                        {installation.branding.welcome ??
                          profile?.welcome ??
                          "Ask what you've got, whether it's protected, or where it could earn more. Every answer shows the evidence behind it."}
                      </p>
                      {/* Before the first message the suggestions belong to the welcome, at the top. */}
                      {suggestions}
                    </div>
                  </div>
                ) : null}
                <ThreadPrimitive.Messages>
                  {() => (
                    <EunomiaMessage
                      busy={busy}
                      challengeBusy={challengeBusy}
                      onHintClick={onHintClick}
                      onConsent={onConsent}
                      onConfirmWrite={onConfirmWrite}
                      onRequestReview={onRequestReview}
                      onFeedback={onFeedback}
                      onAcceptGoal={onAcceptGoal}
                      goalSuggestionRow={goalSuggestionRow}
                      devTools={devTools}
                    />
                  )}
                </ThreadPrimitive.Messages>
              </div>

              {busy ? (
                <p className={styles.workingStatus} role="status" aria-live="polite">
                  <span className={styles.typingDots} aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className={styles.srOnly}>
                    {installation.branding.assistantName} is preparing your answer
                  </span>
                </p>
              ) : null}

              <ThreadPrimitive.ViewportFooter className={styles.composerDock}>
                <ComposerPrimitive.Root className={styles.composerForm}>
                  {/* Once the conversation starts, follow-ups sit by the input. */}
                  {messages.length > 0 ? suggestions : null}
                  <div className={styles.composerShell}>
                    <ComposerPrimitive.Input
                      aria-label="Message"
                      disabled={paused}
                      className={styles.composerTextarea}
                      placeholder={`Ask ${installation.branding.assistantName} something`}
                      rows={1}
                      enterKeyHint="send"
                    />
                    <ComposerPrimitive.Send
                      className={styles.primaryButton}
                      aria-label={busy ? "Send message (working)" : "Send message"}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        <path
                          d="M12 19V5M5 12l7-7 7 7"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </ComposerPrimitive.Send>
                  </div>
                </ComposerPrimitive.Root>
              </ThreadPrimitive.ViewportFooter>
            </ThreadPrimitive.Viewport>
          </ThreadPrimitive.Root>
        </section>
      </MessageMapContext.Provider>
    </AssistantRuntimeProvider>
  );
}
