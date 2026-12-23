import { useState } from "react";
import { useDevPolicy } from "../hooks/useDevPolicy";
import {
  cardLimitLines,
  dataReadMeaning,
  devToolRouteCount,
  devToolsLine,
  fallbackLine,
  FINGERPRINT_EXPLANATION,
  fingerprintLines,
  intentDecisionLine,
  intentLabel,
  keyLimitLine,
  POLICY_INVENTORY_URL,
  recordsLine,
  roleActionLine,
  RULE_SET_LINKS,
  scopeMeaning,
  toolAuthorityLine,
  toolMeaning,
  type PolicyStudioView,
} from "../model/policy-studio";
import styles from "../page.module.css";

type Props = { token: string };

/** A rule set's heading, linked to its section of the inventory. */
function RuleSetHeading({ id, title, href }: { id: string; title: string; href: string }) {
  return (
    <h4 className={styles.recordHeading}>
      <a href={href} target="_blank" rel="noreferrer" title={`Rule set ${id} in the E04 inventory`}>
        {id}
      </a>{" "}
      {title}
    </h4>
  );
}

/** Today's rules, in words. Exported on its own so it can be tested without a fetch. */
export function PolicyStudioRules({ view }: { view: PolicyStudioView }) {
  const pack = view.r5DomainPack;
  const keys = view.r8PlatformKeys;
  return (
    <div className={styles.recordBody} data-testid="policy-studio-rules">
      <p className={styles.metaText}>
        Read only: today&apos;s rules for {view.installation} ({view.domain} domain), read from the
        server&apos;s own tables. R1 to R9 are the rule sets of the{" "}
        <a href={POLICY_INVENTORY_URL} target="_blank" rel="noreferrer">
          E04 policy inventory
        </a>
        ; R4 (sign-in) and R6 (approvals) are not tables and are described there.
      </p>

      <RuleSetHeading id="R1" title="What each kind of question may do" href={RULE_SET_LINKS.r1} />
      <ul className={styles.recordList} data-testid="policy-r1">
        {view.r1IntentPolicy.rows.map((row) => (
          <li key={row.intent ?? "(any other)"} data-allowed={row.allowed}>
            {intentDecisionLine(row)}
          </li>
        ))}
      </ul>

      <RuleSetHeading id="R2" title="Which question may run which tool" href={RULE_SET_LINKS.r2} />
      <ul className={styles.recordList} data-testid="policy-r2">
        {view.r2ToolAuthority.rows.map((row) => (
          <li key={row.tool}>{toolAuthorityLine(row)}</li>
        ))}
        <li>
          Any other tool:{" "}
          {view.r2ToolAuthority.unlistedTool.allowed
            ? "allowed"
            : `refused (${view.r2ToolAuthority.unlistedTool.reason})`}
          .
        </li>
      </ul>

      <RuleSetHeading id="R3" title="Who may do what" href={RULE_SET_LINKS.r3} />
      <ul className={styles.recordList} data-testid="policy-r3">
        {view.r3Roles.actions.map((row) => (
          <li key={row.action}>{roleActionLine(row)}</li>
        ))}
        <li>{recordsLine(view.r3Roles.records)}</li>
        <li>
          Any other action: refused for everyone. Routes any signed-in person may use:{" "}
          {view.r3Roles.anySignedInRoutes.length}, of which{" "}
          {devToolRouteCount(view.r3Roles.anySignedInRoutes)} exist only while developer tools are
          on (R9 counts three more, for reviewers only: this Policy Studio, the Settings panel and
          the partner and key list).
          <details>
            <summary>Show them, each with its reason</summary>
            <ul className={styles.recordList}>
              {view.r3Roles.anySignedInRoutes.map((row) => (
                <li key={row.route}>
                  <code>{row.route}</code> ({row.kind}
                  {row.devToolsOnly ? ", only while developer tools are on" : ""}): {row.reason}
                </li>
              ))}
            </ul>
          </details>
        </li>
      </ul>

      <RuleSetHeading id="R5" title="What this domain offers" href={RULE_SET_LINKS.r5} />
      <ul className={styles.recordList} data-testid="policy-r5">
        <li>
          Kinds of question it answers:
          <ul className={styles.recordList}>
            {pack.intents.map((intent) => (
              <li key={intent}>{intentLabel(intent)}</li>
            ))}
          </ul>
        </li>
        <li>{fallbackLine(pack)}</li>
        <li>
          Savings goals: {pack.features.goals ? "on" : "off"}. Suggested next questions from{" "}
          {pack.features.suggestions === "agent" ? "the assistant" : "the platform's starter list"}.
          Built-in help passages: {pack.features.builtinFaq ? "may be used" : "not used"}.
        </li>
        <li>
          Data the platform&apos;s own system may send:{" "}
          {pack.dataReads.length === 0
            ? "none"
            : pack.dataReads.map((read) => `${read} (${dataReadMeaning(read)})`).join("; ")}
          .
        </li>
        {[...pack.recordTools, ...pack.writeTools].map((tool) => (
          <li key={tool}>
            {tool}: {toolMeaning(tool)}.
          </li>
        ))}
      </ul>

      <RuleSetHeading id="R7" title="Confirmation cards: time limits" href={RULE_SET_LINKS.r7} />
      <ul className={styles.recordList} data-testid="policy-r7">
        {cardLimitLines(view.r7CardTimeLimits).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>

      <RuleSetHeading id="R8" title="Partner systems' keys" href={RULE_SET_LINKS.r8} />
      <ul className={styles.recordList} data-testid="policy-r8">
        {keys.scopes.map((scope) => {
          const routes = keys.routes.filter((row) => row.scope === scope);
          return (
            <li key={scope}>
              A {scope} key ({scopeMeaning(scope)}) may call {routes.length} route
              {routes.length === 1 ? "" : "s"}
              {routes.length > 0 ? ": " : "."}
              {routes.map((row, index) => (
                <span key={row.route}>
                  {index > 0 ? ", " : ""}
                  <code>{row.route}</code>
                </span>
              ))}
            </li>
          );
        })}
        {keys.routes.length === 0 ? (
          <li>The public API is not served here (it needs a database for its keys).</li>
        ) : null}
        <li>{keyLimitLine(keys)}</li>
      </ul>

      <RuleSetHeading id="R9" title="Developer tools switch" href={RULE_SET_LINKS.r9} />
      <p data-testid="policy-r9">{devToolsLine(view.r9DevTools)}</p>

      <h4 className={styles.recordHeading}>
        <a href={RULE_SET_LINKS.fingerprints} target="_blank" rel="noreferrer">
          Rule set fingerprints
        </a>
      </h4>
      <p className={styles.metaText}>{FINGERPRINT_EXPLANATION}</p>
      <ul className={styles.recordList} data-testid="policy-fingerprints">
        {fingerprintLines(view.ruleSetFingerprints).map((line) => (
          <li key={line.ruleSet}>
            {line.ruleSet}: <code>{line.fingerprint}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Policy Studio, developer view only and read only (E04, issue #5): today's
 * rules as the server's own tables give them. Reviewers only; a customer is
 * told so. Read each time it is opened.
 */
export function PolicyStudio({ token }: Props) {
  const [open, setOpen] = useState(false);
  const { view, error, loading } = useDevPolicy(token, open);

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="policy-studio"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Policy Studio (today&apos;s rules)
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {view ? <PolicyStudioRules view={view} /> : null}
    </details>
  );
}
