"use client";

import { useEffect, useState } from "react";
import { InstallationLogo } from "../chat/components/InstallationLogo";
import { InstallationPanel } from "../chat/components/InstallationPanel";
import { PartnersPanel } from "../chat/components/PartnersPanel";
import { PolicyStudio } from "../chat/components/PolicyStudio";
import { ReviewQueuePanel } from "../chat/components/ReviewQueuePanel";
import { SettingsPanel } from "../chat/components/SettingsPanel";
import { SignInControl } from "../chat/components/SignInControl";
import { ThemeSwitch } from "../chat/components/ThemeSwitch";
import { useInstallation } from "../chat/hooks/useInstallation";
import { DEV_TOOLS_ALLOWED } from "../chat/model/dev-tools";
import { InstallationContext } from "../chat/model/installation";
import { signInHref, signInView } from "../chat/model/sign-in";
import chatStyles from "../chat/page.module.css";
import { StaffOnlyNotice } from "./components/StaffOnlyNotice";
import { useAdminAccess } from "./hooks/useAdminAccess";
import styles from "./admin.module.css";

/**
 * The staff page, `/admin` (E09, issue #10; doc 23, section 3, item 9).
 * Served in production as well as in development, unlike the chat page's
 * developer view. It reuses the chat page's own staff panels unchanged; each
 * reads its own route, which checks the role again.
 *
 * Who sees what (model/admin-access.ts): staff (the reviewer role) see the
 * reviewer queue (approvals and challenges waiting for a reviewer, with
 * decision buttons; served in production since 24 December 2026, the owner's
 * decision, doc 23 item 5), the Policy Studio, the Settings panel and the
 * partner and key list; anyone else
 * sees "Staff only" and no data. The Installation panel is a developer tool
 * (its API route exists only while developer tools are on, and lets anyone
 * signed in read it), so it is drawn here only for staff, and only in a build
 * with developer tools allowed.
 *
 * A decision the web server refused because the person or token changed
 * (409), or that the page stopped before sending because the session changed
 * (issue #240), is reported above the panels, in `sendNotice`, not inside the
 * reviewer queue: the page then follows the new person at once, and the
 * panels are hidden while that person's staff check runs (issue #236). The
 * message holds no queue data, so it may stay for whoever is now in front of
 * the page; it goes when a new decision is opened.
 */
export function AdminPage() {
  const installation = useInstallation();
  const [typedToken, setTypedToken] = useState("");
  const { access, session, token, viewer, retrySession, checkViewer } = useAdminAccess(typedToken);
  /** Set once React runs in the page, so a browser test knows clicks and typing will be seen. */
  const [ready, setReady] = useState(false);
  const [path, setPath] = useState("/admin");
  const [sendNotice, setSendNotice] = useState<string | null>(null);

  useEffect(() => {
    setReady(true);
    setPath(`${window.location.pathname}${window.location.search}`);
  }, []);

  const signIn = signInView(session, false, path);

  return (
    <InstallationContext.Provider value={installation}>
      <div className={`${chatStyles.shell} ${styles.page}`}>
        <header className={chatStyles.headerBar}>
          <div className={chatStyles.brandLockup}>
            <InstallationLogo size={44} className={chatStyles.brandMark} />
            <div>
              <p className={chatStyles.headerEyebrow}>{installation.branding.assistantName}</p>
              <h1 className={chatStyles.headerTitle}>Staff panels</h1>
            </div>
            <ThemeSwitch />
          </div>
          <div className={chatStyles.headerActions}>
            <SignInControl view={signIn} />
          </div>
        </header>
        <main
          className={styles.main}
          data-testid="admin-page"
          data-ready={ready || undefined}
          data-access={access.kind}
        >
          {sendNotice ? (
            <p className={styles.helpText} role="status" data-testid="admin-send-notice">
              {sendNotice}
            </p>
          ) : null}
          {access.kind === "staff" && token && viewer ? (
            <>
              <section className={styles.card} aria-labelledby="reviewer-queue-heading">
                <h2 id="reviewer-queue-heading" className={styles.cardTitle}>
                  Waiting for a reviewer
                </h2>
                <p className={styles.helpText}>
                  Approvals and challenges waiting for a decision. Each button asks you to confirm
                  first, and the server checks again that you are a reviewer.
                </p>
                <ReviewQueuePanel
                  token={token}
                  viewer={viewer}
                  checkViewer={checkViewer}
                  onPageNotice={setSendNotice}
                />
              </section>
              <section className={styles.card} aria-labelledby="reviewer-panels-heading">
                <h2 id="reviewer-panels-heading" className={styles.cardTitle}>
                  Rules, settings and partners
                </h2>
                <p className={styles.helpText}>
                  Read only. Open a panel to read it; nothing here changes the server. Keys and
                  customer grants are still made with the platform-key command, and settings in the
                  server&apos;s environment.
                </p>
                <PolicyStudio token={token} />
                <SettingsPanel token={token} />
                <PartnersPanel token={token} />
              </section>
              {DEV_TOOLS_ALLOWED ? (
                <section
                  className={styles.card}
                  aria-labelledby="developer-panels-heading"
                  data-testid="admin-developer-panels"
                >
                  <h2 id="developer-panels-heading" className={styles.cardTitle}>
                    Developer tools
                  </h2>
                  <p className={styles.helpText}>
                    Shown only where developer tools are on (never in production by default).
                  </p>
                  <InstallationPanel token={token} />
                </section>
              ) : null}
            </>
          ) : (
            <StaffOnlyNotice
              access={access}
              signInHref={signInHref(path)}
              onToken={setTypedToken}
              onChangeToken={() => setTypedToken("")}
              onRetry={retrySession}
            />
          )}
        </main>
      </div>
    </InstallationContext.Provider>
  );
}
