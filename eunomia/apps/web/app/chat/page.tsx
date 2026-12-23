"use client";

import { useCallback, useEffect, useState } from "react";
import { AdaptivePromptPanel } from "./components/AdaptivePromptPanel";
import { ModelModePill } from "./components/ModelModePill";
import { DemoAccessControl } from "./components/DemoAccessControl";
import { InstallationLogo } from "./components/InstallationLogo";
import { EunomiaThread } from "./components/EunomiaThread";
import { ObservabilityPane } from "./components/ObservabilityPane";
import { ScenarioPlayer } from "./scenario-player/ScenarioPlayer";
import { TerminologyPanel } from "./components/TerminologyPanel";
import { SessionEndedNotice, SignInControl } from "./components/SignInControl";
import { ThemeSwitch } from "./components/ThemeSwitch";
import { useAdaptiveMemory } from "./hooks/useAdaptiveMemory";
import { useOnlineModels } from "./hooks/useOnlineModels";
import { useApprovalWatch } from "./hooks/useApprovalWatch";
import { useAuthToken } from "./hooks/useAuthToken";
import { useChatTurns } from "./hooks/useChatTurns";
import { useGoalsFeature } from "./hooks/useGoalsFeature";
import { useInstallation } from "./hooks/useInstallation";
import { useSignIn } from "./hooks/useSignIn";
import { useProfiles } from "./hooks/useProfiles";
import { InstallationContext, starterPrompts } from "./model/installation";
import { pageTitle } from "./model/page-installation";
import { useRealtimeStream } from "./hooks/useRealtimeStream";
import { useCustomerPreview } from "./hooks/useCustomerPreview";
import { DEV_TOOLS_ALLOWED, showDevTools } from "./model/dev-tools";
import { maintenanceMessage } from "./model/maintenance";
import { OFFLINE_CHOICE, type ModelChoice } from "./model/model-mode";
import { defaultToken, REALTIME_AUTH_ERROR } from "./model/api";
import { consentSummary } from "./model/chat-transport";
import { approvalOutcomeMessage, latestApprovalDecision } from "./model/approval-outcome";
import { getDefaultDemoToken } from "./model/demo-profiles";
import { confirmWrite } from "./model/writes";
import { NO_GOAL_KEY, type GoalRequest } from "./model/goals-feature";
import styles from "./page.module.css";

/**
 * Composition root for the chat page. It wires the hooks together and lays out
 * the components. Behaviour lives in `hooks/`, rules in `model/`, markup in
 * `components/`.
 */
export default function ChatPage() {
  const { token, tokenInput, setTokenInput, tokenRef, commitToken, selectToken } = useAuthToken(
    getDefaultDemoToken(defaultToken),
  );
  /** Sign-in through the organisation's provider: "off" keeps the demo profile switcher. */
  const signIn = useSignIn();
  const profiles = useProfiles(token);
  const activeProfile = profiles.people.find((person) => person.token === token);
  const [customerPreview, setCustomerPreview] = useCustomerPreview();
  /** One switch for every developer tool: the deployment allows them and the developer is not previewing. */
  const devTools = showDevTools(DEV_TOOLS_ALLOWED, customerPreview);
  const [modelChoice, setModelChoice] = useState<ModelChoice>(OFFLINE_CHOICE);
  const onlineModels = useOnlineModels(token);

  const adaptive = useAdaptiveMemory(token);
  /** Which platform and domain this is, and how it looks (docs/installation-extraction.md, fix 1). */
  const installation = useInstallation();
  /** The goal screens, loaded only where the installation has goals (E01 PR 6); null elsewhere. */
  const goals = useGoalsFeature(installation.features.goals);
  /** "<goal id>:<version>" of the goal in force, told by the goal card; the record reads again when it changes. */
  const [goalKey, setGoalKey] = useState(NO_GOAL_KEY);
  useEffect(() => {
    if (!installation.loaded) return;
    document.title = pageTitle(installation.branding);
  }, [installation]);
  const stream = useRealtimeStream(token, tokenRef);
  /** One selected turn for the whole page: the rail and the observability cards follow it. */
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  /**
   * The turn the observability pane shows: the one picked (rail or card) or
   * the one scrolled to, whichever happened last. Scrolling never moves the
   * chat, so the two cannot fight.
   */
  const [paneTurnId, setPaneTurnId] = useState<string | null>(null);
  const selectTurn = useCallback((messageId: string) => {
    setSelectedTurnId(messageId);
    setPaneTurnId(messageId);
  }, []);
  /** The Scenario Player is open: on a wide screen the page moves right to make room for it. */
  const [playerOpen, setPlayerOpen] = useState(false);
  /** "Yes, note it" on a suggested goal: the goal card opens with it (owner decision 2026-11-04). */
  const [goalRequest, setGoalRequest] = useState<GoalRequest | null>(null);
  /** Developer view: where the FAQ step searches; kept for every turn, typed or played. */
  const [faqSource, setFaqSource] = useState<"builtin" | "corpus">("builtin");
  const chat = useChatTurns({
    faqSource,
    onGoalAction: (action) => setGoalRequest({ kind: action, nonce: Date.now() }),
    token,
    tokenRef,
    commitToken,
    modelChoice,
    memory: adaptive,
  });
  const approvalDecision = latestApprovalDecision(stream.events);
  useApprovalWatch(
    token,
    adaptive.pendingApprovalId,
    (approvalId, record) => {
      adaptive.clearApproval(approvalId);
      chat.resolveApproval(approvalId, record?.status ?? null);
      const outcome = approvalOutcomeMessage(record);
      if (outcome) chat.appendAssistant(outcome.content, outcome.toolResult);
    },
    approvalDecision,
  );

  // Two different problems, so show both: a failed request, and a stream that
  // cannot authenticate. The stream message follows the live stream status, so
  // it disappears on its own once the token is fixed.
  const errors = [chat.error, stream.status === "auth-failed" ? REALTIME_AUTH_ERROR : null].filter(
    (message): message is string => message !== null,
  );

  function onPickPrompt(prompt: string) {
    void chat.send(prompt, prompt);
  }

  return (
    <InstallationContext.Provider value={installation}>
      <main
        className={styles.shell}
        data-customer-preview={customerPreview || undefined}
        data-player-open={(devTools && playerOpen) || undefined}
      >
        {DEV_TOOLS_ALLOWED && customerPreview ? (
          // Never in production: there the tools are not allowed, so there is nothing to preview or exit.
          <div className={styles.previewBanner} role="status" data-testid="customer-preview-banner">
            <span>
              Customer view: this is what a customer sees, with every developer tool hidden.
            </span>
            <button type="button" onClick={() => setCustomerPreview(false)}>
              Exit customer view
            </button>
          </div>
        ) : null}
        <header className={styles.headerBar}>
          <div className={styles.brandLockup}>
            <InstallationLogo size={44} className={styles.brandMark} />
            <div>
              <p className={styles.headerEyebrow}>{installation.branding.eyebrow}</p>
              <h1 className={styles.headerTitle}>{installation.branding.assistantName}</h1>
            </div>
            <ThemeSwitch />
          </div>
          <div className={styles.headerActions}>
            <SignInControl view={signIn} />
            {/* The customer's own goal: shown in both views, only where the domain has goals. */}
            {goals ? (
              <goals.Card
                key={token}
                token={token}
                request={goalRequest}
                today={new Date().toISOString().slice(0, 10)}
                onGoalChange={setGoalKey}
              />
            ) : null}
            {devTools ? (
              <>
                <ScenarioPlayer
                  token={token}
                  send={(message, experimentId) =>
                    chat.send(message, undefined, undefined, experimentId)
                  }
                  startNewConversation={chat.startNewConversation}
                  onOpenChange={setPlayerOpen}
                  faqSource={faqSource}
                  onFaqSourceChange={setFaqSource}
                  people={profiles.people}
                  onSignInAs={selectToken}
                />
                <button
                  type="button"
                  role="switch"
                  aria-checked={false}
                  className={styles.previewSwitch}
                  onClick={() => setCustomerPreview(true)}
                  data-testid="customer-preview-switch"
                >
                  Customer view
                </button>
                <TerminologyPanel />
                <ModelModePill
                  choice={modelChoice}
                  models={onlineModels}
                  onChoose={setModelChoice}
                />
                {/* With sign-in on the web server ignores this token, so the switcher would do nothing. */}
                {signIn.kind === "off" ? (
                  <DemoAccessControl
                    label={profiles.label}
                    people={profiles.people}
                    activeProfile={activeProfile}
                    tokenInput={tokenInput}
                    onTokenInputChange={setTokenInput}
                    onCommitToken={commitToken}
                    onSelectProfile={selectToken}
                  />
                ) : null}
              </>
            ) : null}
          </div>
        </header>

        <div className={devTools ? styles.layoutGrid : styles.layoutSingle}>
          <section className={styles.chatColumn} aria-label="Chat with Eunomia">
            {devTools && chat.modelNotice ? (
              <p className={styles.modelNotice} role="status" data-testid="model-notice">
                {chat.modelNotice}
              </p>
            ) : null}
            {chat.maintenanceUntil ? (
              <p
                className={styles.maintenanceBanner}
                role="status"
                data-testid="maintenance-banner"
              >
                {maintenanceMessage(
                  chat.maintenanceUntil,
                  installation.branding.assistantName,
                  Date.now(),
                  installation.locale,
                )}
              </p>
            ) : null}
            <SessionEndedNotice view={signIn} />
            {errors.map((message) => (
              <p key={message} className={styles.errorText} role="alert">
                {message}
              </p>
            ))}
            {chat.retryMessage ? (
              <button
                type="button"
                className={`eu-button ${styles.retryButton}`}
                disabled={chat.busy}
                onClick={() => void chat.retry()}
              >
                Try again
              </button>
            ) : null}
            <EunomiaThread
              messages={chat.messages}
              profile={activeProfile}
              busy={chat.busy}
              paused={chat.maintenanceUntil !== null}
              challengeBusy={chat.challengeBusy}
              onSend={async (message) => {
                await chat.send(message);
              }}
              onHintClick={onPickPrompt}
              onConsent={(consent) =>
                void chat.send(
                  consentSummary(consent.riskProfile, consent.includeIsa),
                  undefined,
                  consent,
                )
              }
              onConfirmWrite={(writeId, accountId, amountMinorUnits) =>
                confirmWrite(token, writeId, accountId, amountMinorUnits)
              }
              onRequestReview={chat.requestHumanReview}
              onAcceptGoal={(message) => {
                if (!message.goalSuggestion || !message.traceId) return;
                setGoalRequest({
                  kind: "suggested",
                  purpose: message.goalSuggestion.purpose,
                  fromTraceId: message.traceId,
                  nonce: Date.now(),
                });
              }}
              goalSuggestionRow={goals?.SuggestionRow}
              onFeedback={(message, rating, reason) =>
                void chat.sendFeedback(message, rating, reason)
              }
              selectedTurnId={selectedTurnId}
              onSelectTurn={selectTurn}
              onTurnInView={setPaneTurnId}
              turnProgress={chat.turnProgress}
              devTools={devTools}
              suggestions={
                <AdaptivePromptPanel
                  prompts={
                    installation.features.suggestions === "starters"
                      ? starterPrompts(installation)
                      : adaptive.promptsFor(chat.messages.length === 0, [
                          ...chat.messages.filter((m) => m.role === "user").map((m) => m.content),
                          // Already one click away on the latest reply, just above this row.
                          ...(chat.messages.at(-1)?.hints ?? []).map((hint) => hint.prompt),
                        ])
                  }
                  disabled={chat.busy}
                  onPick={onPickPrompt}
                />
              }
            />
          </section>

          {devTools ? (
            <ObservabilityPane
              token={token}
              streamStatus={stream.status}
              turnProgress={chat.turnProgress}
              events={stream.events}
              selectedTurnId={paneTurnId}
              onSelectTurn={selectTurn}
              recordRefreshKey={`${chat.messages.length}:${goals ? goalKey : NO_GOAL_KEY}`}
              goalSummary={goals?.summary}
            />
          ) : null}
        </div>
      </main>
    </InstallationContext.Provider>
  );
}
