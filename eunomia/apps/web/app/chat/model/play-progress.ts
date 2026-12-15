import type { GuardPlayView, ProgressView } from "./scenario-player";

/**
 * How often the page asks the server how far a scored play has got: every
 * 3 seconds. A play takes seconds to minutes; asking more often only adds
 * requests without showing anything new, and waiting longer makes the count
 * feel stuck.
 */
export const PLAY_POLL_INTERVAL_MS = 3000;

/**
 * How a play is going. "interrupted" means the server stopped partway (for
 * example a restart) and has recorded nothing for several minutes, so the
 * play will not finish by itself: score again to start over.
 */
export type PlayStatus = "running" | "done" | "failed" | "interrupted";

/** What the server says about a play (`GET .../runs/:runId/progress`, and the answer that starts it). */
export type PlayProgressView = {
  status: PlayStatus;
  file: string;
  /** Rows played so far, counting the guard sets' rows played beside the dataset. */
  played: number;
  /** Rows to play in all. */
  total: number;
  /** Why it failed, in a plain sentence; only when status is "failed". */
  error?: string;
  /** The results, once done. */
  result?: {
    splits: ProgressView["splits"];
    signInRefused: string[];
    guards: GuardPlayView[];
  };
};

/** A play that has ended, one way or another: there is nothing more to wait for. */
export function isFinished(status: PlayStatus): boolean {
  return status !== "running";
}

/** "Played 12 of 60". */
export function playedLine(progress: Pick<PlayProgressView, "played" | "total">): string {
  return `Played ${progress.played} of ${progress.total}`;
}

/** The sentence shown when a play ends without results. */
export function endedLine(progress: Pick<PlayProgressView, "status" | "error">): string {
  if (progress.status === "failed") return progress.error ?? "The set could not be scored.";
  return "The server stopped partway through this play, so it will not finish. Score again to start it over.";
}

/**
 * Reads a play's progress now and then until it has ended or `signal` is
 * aborted (the player closed). Gives every reading to `onUpdate`, and the
 * last one back, or null when stopped early. `sleep` is replaceable so tests
 * need not wait.
 */
export async function watchPlay(
  read: () => Promise<PlayProgressView>,
  onUpdate: (progress: PlayProgressView) => void,
  options: {
    signal: AbortSignal;
    intervalMs?: number;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
): Promise<PlayProgressView | null> {
  const sleep = options.sleep ?? waitOrAbort;
  while (!options.signal.aborted) {
    const progress = await read();
    if (options.signal.aborted) return null;
    onUpdate(progress);
    if (isFinished(progress.status)) return progress;
    await sleep(options.intervalMs ?? PLAY_POLL_INTERVAL_MS, options.signal);
  }
  return null;
}

/** Waits the given time, or less if aborted meanwhile. */
function waitOrAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}
