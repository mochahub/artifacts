import { effect, type Signal, signal } from "@preact/signals";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { ApiFailure, parseJson, readText } from "./api.ts";
import { live } from "./events.ts";
import { identityEpoch } from "./session.ts";

export type Remote<T> = {
  data: Signal<T | null>;
  error: Signal<ApiFailure | null>;
  /** True until this path has a remembered answer or its first response, good or bad. */
  loading: boolean;
  /** Asks again. Never rejects: a failure lands in `error`. */
  refresh(): Promise<void>;
};

/** `ahead`: when it was fetched for a page about to open, which needn't ask again on arriving. */
const remembered = new Map<string, { text: string; data: unknown; ahead?: number }>();
const AHEAD_MS = 10_000;
const REMEMBER = 60;
effect(() => {
  void identityEpoch.value;
  remembered.clear();
});

/** The answer already here for a path, or undefined. */
export const recall = <T>(path: string) => remembered.get(path)?.data as T | undefined;

/** Whether what is here was fetched just now, for the page about to open. */
export const isAhead = (path: string) => Date.now() - (remembered.get(path)?.ahead ?? 0) < AHEAD_MS;

/** Fetches what a page will poll, before it is on screen. Never rejects: a failure is the page's to show. */
export async function fetchAhead<T>(path: string, { text = false } = {}): Promise<T | null> {
  const state = pollState<T>(path, identityEpoch.peek(), true, false, text);
  await state.refresh(path, () => true);
  const entry = remembered.get(path);
  if (state.error.peek() || !entry) return null;
  entry.ahead = Date.now();
  return entry.data as T;
}

/**
 * Each mounted poll owns its answer and only accepts requests from its identity and current path. With
 * `text`, the answer isn't JSON and is kept as it came.
 */
export function pollState<T>(path: string | null, epoch: number, keep: boolean, fresh = !keep, text = false) {
  const known = (path: string | null) => (keep && !fresh && path ? remembered.get(path) : undefined);
  const seen = known(path);
  const data = signal<T | null>((seen?.data as T) ?? null);
  const error = signal<ApiFailure | null>(null);
  const answered = signal(0);
  let settled = seen ? path : null;
  let last = seen?.text;
  let started = 0;
  let finished = 0;

  function start(path: string | null) {
    if (settled !== path) {
      const cached = known(path);
      if (cached) {
        data.value = cached.data as T;
        settled = path;
        answered.value += 1;
      }
      last = cached?.text;
    }
    error.value = null;
  }

  async function refresh(path: string, isCurrent: () => boolean) {
    if (epoch !== identityEpoch.peek() || !isCurrent()) return;
    const request = ++started;
    const current = () => epoch === identityEpoch.peek() && isCurrent() && request > finished;
    try {
      // Fresh-only polls also bypass the service worker's offline fallback.
      const response = await fetch(path, fresh ? { cache: "no-cache" } : undefined);
      if ([401, 403, 404, 410].includes(response.status) && epoch === identityEpoch.peek()) {
        // The address can stay in the cache after the component has left it.
        remembered.delete(path);
        if (current()) {
          data.value = null;
          last = undefined;
          // An older success cannot undo a denial while its error body is being read.
          finished = request - 1;
        }
      }
      const body = await readText(response);
      if (!current()) return;
      if (body !== last) {
        data.value = text ? (body as T) : parseJson<T>(response.status, body);
        last = body;
      }
      if (keep) {
        remembered.delete(path);
        remembered.set(path, { text: body, data: data.value });
        if (remembered.size > REMEMBER) remembered.delete(remembered.keys().next().value as string);
      }
      error.value = null;
    } catch (failure) {
      if (!current()) return;
      error.value =
        failure instanceof ApiFailure ? failure : new ApiFailure(0, "network", "Couldn't reach the server.");
      last = undefined;
      // What is here answered another address: it must not stand in for this one.
      if (settled !== path) data.value = null;
    }
    finished = request;
    settled = path;
    answered.value += 1;
  }

  function loading(path: string | null) {
    // Re-render even when the answer's text is unchanged.
    void answered.value;
    return path !== null && settled !== path;
  }

  return { data, error, start, refresh, loading };
}

/** Poll while visible. Retyping a search keeps its results on screen between answers. */
export function usePoll<T>(
  path: string | null,
  everyMs: number,
  {
    remember = true,
    fresh = !remember,
    text = false,
  }: { remember?: boolean; fresh?: boolean; text?: boolean } = {},
): Remote<T> {
  const epoch = identityEpoch.value;
  const state = useMemo(
    () => pollState<T>(path, epoch, remember, fresh, text),
    [epoch, remember, fresh, fresh ? path : null],
  );
  const address = useMemo(() => ({ path }), [path]);
  const current = useRef<typeof address | null>(address);
  current.current = address;
  // While rendering, so an answer already here is drawn with its address and not a frame later.
  useMemo(() => state.start(path), [state, address]);

  async function refresh() {
    if (path) await state.refresh(path, () => current.current === address);
  }
  useEffect(() => {
    current.current = address;
    if (!path || fresh || !isAhead(path)) refresh();
    else delete remembered.get(path)?.ahead;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      // With a stream open, fast polls drop to one a minute: a safety net for an event that got lost.
      if (live.value && everyMs < 60_000 && (ticks * everyMs) % 60_000 !== 0) return;
      if (document.visibilityState === "visible") refresh();
    }, everyMs);
    return () => {
      if (current.current === address) current.current = null;
      clearInterval(timer);
    };
  }, [address, state, everyMs]);

  return { data: state.data, error: state.error, loading: state.loading(path), refresh };
}
