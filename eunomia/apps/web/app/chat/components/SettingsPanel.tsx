import { useState } from "react";
import { useDevSettings } from "../hooks/useDevSettings";
import { SETTINGS_INVENTORY_URL, settingsRows, type SettingsView } from "../model/settings-panel";
import styles from "../page.module.css";

type Props = { token: string };

/** The settings in force, in words. Exported on its own so it can be tested without a fetch. */
export function SettingsList({ view }: { view: SettingsView }) {
  return (
    <div className={styles.recordBody} data-testid="settings-panel-values">
      <p className={styles.metaText}>
        Read only: the settings this server started with, as values. Secrets are never shown. Each
        setting is described in the{" "}
        <a href={SETTINGS_INVENTORY_URL} target="_blank" rel="noreferrer">
          E09 inventory, section 1.5
        </a>
        ; they are changed in the server&apos;s environment, not here.
      </p>
      <dl className={styles.settingsList}>
        {settingsRows(view).map((row) => (
          <div key={row.id} data-testid={`setting-${row.id}`}>
            <dt>{row.label}</dt>
            <dd>
              <strong>{row.value}</strong>
              <br />
              <span className={styles.metaText}>
                {row.explanation}
                {row.link ? (
                  <>
                    {" "}
                    <a href={row.link.href} target="_blank" rel="noreferrer">
                      {row.link.text}
                    </a>
                  </>
                ) : null}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The Settings panel, developer view only and read only (E09, issue #10; doc
 * 23, section 3, item 3): the settings in force an administrator needs to
 * know about. Reviewers only; a customer is told so and sees no value. Read
 * each time it is opened.
 */
export function SettingsPanel({ token }: Props) {
  const [open, setOpen] = useState(false);
  const { view, error, loading } = useDevSettings(token, open);

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="settings-panel"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Settings (read only)
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {view ? <SettingsList view={view} /> : null}
    </details>
  );
}
