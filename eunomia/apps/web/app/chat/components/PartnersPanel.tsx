import { useState } from "react";
import { useDevPartners } from "../hooks/useDevPartners";
import {
  customersSummary,
  emptyStateMessage,
  keyRows,
  PARTNERS_INVENTORY_URL,
  partnerHeading,
  PUBLIC_API_DOC_URL,
  quoteCustomerId,
  timeOrWords,
  type Partner,
  type PartnersView,
} from "../model/partners-panel";
import styles from "../page.module.css";

type Props = { token: string };

/** One partner: its keys, each as a labelled list, then the customers it may act for. */
function PartnerSection({ partner }: { partner: Partner }) {
  const headingId = `partner-${partner.partnerId}-heading`;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`partner-${partner.partnerId}`}
      className={styles.recordBody}
    >
      <h4 id={headingId} className={styles.recordHeading}>
        {partnerHeading(partner)}
      </h4>
      {partner.keys.length === 0 ? (
        <p className={styles.metaText}>
          No platform key yet: its server cannot call the public API.
        </p>
      ) : (
        <ul
          className={styles.recordList}
          aria-label={`Platform keys of partner ${partner.partnerId}`}
        >
          {partner.keys.map((key) => (
            <li key={key.keyId} data-testid={`partner-key-${key.keyId}`} data-status={key.status}>
              <strong>{key.name}</strong>
              <dl className={styles.settingsList}>
                {keyRows(key).map((row) => (
                  <div key={row.id}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      <p className={styles.metaText}>{customersSummary(partner)}</p>
      {partner.customers.length > 0 ? (
        <ul
          className={styles.recordList}
          aria-label={`Customers partner ${partner.partnerId} may act for`}
          data-testid={`partner-customers-${partner.partnerId}`}
        >
          {partner.customers.map((customer) => (
            <li key={customer.customerId}>
              <code>{quoteCustomerId(customer.customerId)}</code>, granted{" "}
              {timeOrWords(customer.grantedAt, "at a time not recorded")}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The partners, their keys and customers, in words. Exported on its own so it can be tested without a fetch. */
export function PartnersList({ view }: { view: PartnersView }) {
  const empty = emptyStateMessage(view);
  return (
    <div className={styles.recordBody} data-testid="partners-panel-values">
      <p className={styles.metaText}>
        Read only: every partner of the public API (a business whose own server calls it with a
        platform key), named by a key or a customer grant. A key&apos;s secret and its stored hash
        are never shown. Keys and grants are made, rotated and revoked with the platform-key
        command, not here; see the{" "}
        <a href={PARTNERS_INVENTORY_URL} target="_blank" rel="noreferrer">
          E09 inventory, section 1.3
        </a>{" "}
        and the{" "}
        <a href={PUBLIC_API_DOC_URL} target="_blank" rel="noreferrer">
          public API guide
        </a>
        .
      </p>
      {empty ? (
        <p className={styles.metaText} role="status" data-testid="partners-panel-empty">
          {empty}
        </p>
      ) : (
        view.partners.map((partner) => <PartnerSection key={partner.partnerId} partner={partner} />)
      )}
    </div>
  );
}

/**
 * The partner and key list, developer view only and read only (E09, issue
 * #10; doc 23, section 3, item 4). Reviewers only; a customer is told so and
 * sees no partner. Read each time it is opened.
 */
export function PartnersPanel({ token }: Props) {
  const [open, setOpen] = useState(false);
  const { view, error, loading } = useDevPartners(token, open);

  return (
    <details
      className={`eu-disclosure ${styles.recordDisclosure}`}
      data-testid="partners-panel"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Partners and keys (read only)
        {loading ? <span className={styles.metaText}> · reading…</span> : null}
      </summary>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      {view ? <PartnersList view={view} /> : null}
    </details>
  );
}
