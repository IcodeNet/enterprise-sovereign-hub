import { useEffect, useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import { joinProfiles, type DemoProfile, type ProfileView } from "../model/demo-profiles";

export type ProfilesState = { label: string; people: DemoProfile[] };

/**
 * The people this installation shows, read again when the token changes. A
 * refused token leaves the list as it was, so the picker still works to get
 * back to a valid profile.
 */
export function useProfiles(token: string): ProfilesState {
  const [state, setState] = useState<ProfilesState>({ label: "Profile", people: [] });
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl(ROUTES.profiles), { headers: authHeaders(token) })
      .then(async (response) =>
        response.ok ? ((await response.json()) as { label: string; people: ProfileView[] }) : null,
      )
      .then((body) => {
        if (cancelled || !body) return;
        setState({ label: body.label, people: joinProfiles(body.people) });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [token]);
  return state;
}
