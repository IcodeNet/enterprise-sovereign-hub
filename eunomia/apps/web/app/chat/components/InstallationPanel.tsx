import { useState } from "react";
import { useDevInstallation } from "../hooks/useDevInstallation";
import {
  brandingFromLabel,
  databaseLine,
  faqLine,
  logoLine,
  profilesLine,
  modelsLine,
  probeLine,
  recordToolLine,
  recordsLine,
  writeLine,
  themeLine,
  toolLine,
} from "../model/installation-panel";
import styles from "../page.module.css";

type Props = { token: string };

/**
 * The installation panel (owner ask 2026-11-06), developer view only: which
 * domain and platform this server serves, and for the FAQ, the tools, the
 * models, the services and each branding value, where it comes from and
 * whether it is set up. Read each time it is opened.
 */
export function InstallationPanel({ token }: Props) {
  const [open, setOpen] = useState(false);
  const { view, error, loading } = useDevInstallation(token, open);

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="installation-panel"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Installation{view ? `: ${view.installation} (${view.domain})` : ""}
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {view ? (
        <div className={styles.recordBody}>
          <h4 className={styles.recordHeading}>Platform and domain</h4>
          <ul className={styles.recordList} data-testid="installation-folders">
            <li>
              Platform:{" "}
              {view.folders.platform ?? `${view.installation} (no folder: domain defaults only)`}
            </li>
            <li>Domain: {view.folders.domain}</li>
            <li>
              Intents: {view.intents.join(", ")}
              {view.fallbackIntent ? `; anything else goes to ${view.fallbackIntent}` : ""}
            </li>
            <li>
              Goals {view.features.goals ? "on" : "off"}; suggested questions from{" "}
              {view.features.suggestions === "agent" ? "the agent" : "the platform's starters"}
            </li>
          </ul>

          <h4 className={styles.recordHeading}>FAQ</h4>
          <p data-testid="installation-faq" data-passed={view.faq.corpus?.passed ?? undefined}>
            {faqLine(view)}
          </p>

          <h4 className={styles.recordHeading}>Tools</h4>
          <ul className={styles.recordList} data-testid="installation-tools">
            {view.tools.map((tool) => (
              <li key={tool.name}>{toolLine(tool)}</li>
            ))}
          </ul>
          {view.toolsNotInDomain.length > 0 ? (
            <p className={styles.metaText}>Never run here: {view.toolsNotInDomain.join(", ")}</p>
          ) : null}

          {view.records &&
          (view.records.tools.length > 0 || (view.records.writes ?? []).length > 0) ? (
            <>
              <h4 className={styles.recordHeading}>Platform systems</h4>
              <p data-testid="installation-records" data-passed={view.records.passed}>
                {recordsLine(view.records)}
              </p>
              <ul className={styles.recordList}>
                {view.records.errors.map((problem) => (
                  <li key={problem} className={styles.errorText}>
                    {problem}
                  </li>
                ))}
                {view.records.tools.map((tool) => (
                  <li key={tool.name}>{recordToolLine(tool)}</li>
                ))}
                {(view.records.writes ?? []).map((write) => (
                  <li key={write.name} data-testid="installation-write">
                    {writeLine(write)}
                  </li>
                ))}
                {view.records.localHosts.map((host) => (
                  <li key={host} className={styles.errorText}>
                    {host} is sent to this machine (local development setting)
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <h4 className={styles.recordHeading}>Models and services</h4>
          <ul className={styles.recordList} data-testid="installation-services">
            <li>Live models: {modelsLine(view.models)}</li>
            <li>Database: {databaseLine(view.services.database)}</li>
            <li>
              Langfuse:{" "}
              {view.services.langfuse.configured
                ? view.services.langfuse.host
                : "not configured (spans are dropped)"}
            </li>
            {Object.entries(view.services.probes).map(([name, probe]) => (
              <li key={name}>{probeLine(name, probe)}</li>
            ))}
          </ul>

          <h4 className={styles.recordHeading}>Theme</h4>
          <p data-testid="installation-theme" data-passed={view.theme.passed}>
            {themeLine(view.theme)}
          </p>
          {view.theme.errors.length > 0 ? (
            <ul className={styles.recordList}>
              {view.theme.errors.map((problem) => (
                <li key={problem} className={styles.errorText}>
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}

          <h4 className={styles.recordHeading}>Profiles</h4>
          <p data-testid="installation-profiles" data-passed={view.profiles.passed}>
            {profilesLine(view.profiles)}
          </p>
          {view.profiles.errors.length > 0 ? (
            <ul className={styles.recordList}>
              {view.profiles.errors.map((problem) => (
                <li key={problem} className={styles.errorText}>
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}

          <h4 className={styles.recordHeading}>Logo</h4>
          <p data-testid="installation-logo-check" data-passed={view.logo.passed}>
            {logoLine(view.logo)}
          </p>
          {view.logo.errors.length > 0 ? (
            <ul className={styles.recordList}>
              {view.logo.errors.map((problem) => (
                <li key={problem} className={styles.errorText}>
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}

          {view.locale ? (
            <>
              <h4 className={styles.recordHeading}>Language, currency and time</h4>
              <ul className={styles.recordList} data-testid="installation-locale">
                {view.locale.values.map((row) => (
                  <li key={row.key} data-from={row.from}>
                    {row.key}: {row.value}{" "}
                    <span className={styles.metaText}>· {brandingFromLabel(row.from, view)}</span>
                  </li>
                ))}
                {view.locale.errors.map((problem) => (
                  <li key={problem} className={styles.errorText}>
                    Not used: {problem}
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <h4 className={styles.recordHeading}>Branding</h4>
          <ul className={styles.recordList} data-testid="installation-branding">
            {view.branding.map((row) => (
              <li key={row.key} data-from={row.from}>
                {row.key}: {row.value || "(none)"}{" "}
                <span className={styles.metaText}>· {brandingFromLabel(row.from, view)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </details>
  );
}
