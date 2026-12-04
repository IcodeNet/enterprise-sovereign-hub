import { useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { CustomerRecord } from "../model/customer-record";

export type CustomerRecordState = {
  record: CustomerRecord | null;
  /** Null while loading or when it loaded; a sentence when it could not be read. */
  error: string | null;
  loading: boolean;
};

/**
 * The signed-in customer's record, read only while the panel is open. It is
 * read again whenever `refreshKey` changes (the page passes the message count
 * and the goal version), so a goal saved or a turn served shows without a reload.
 */
export function useCustomerRecord(
  token: string,
  enabled: boolean,
  refreshKey: string,
): CustomerRecordState {
  const [state, setState] = useState<CustomerRecordState>({
    record: null,
    error: null,
    loading: false,
  });

  useEffect(() => {
    if (!enabled || !token) return;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    fetch(apiUrl(ROUTES.devCustomerRecord), { headers: authHeaders(token) })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`The customer record could not be read (HTTP ${response.status}).`);
        return (await response.json()) as CustomerRecord;
      })
      .then((record) => {
        if (!cancelled) setState({ record, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            record: null,
            error:
              error instanceof Error ? error.message : "The customer record could not be read.",
            loading: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [token, enabled, refreshKey]);

  return state;
}
