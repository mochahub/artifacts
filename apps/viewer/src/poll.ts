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

const remembered = new Map<string, { text: string; data: unknown }>();
const REMEMBER = 60;
effect(() => {
  void identityEpoch.value;
  remembered.clear();
});

/** Each mounted poll owns its answer and only accepts requests from its identity and current path. */
export function pollState<T>(path: string | null, epoch: number, keep: boolean, fresh = !keep) {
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
      const text = await readText(response);
      if (!current()) return;
      if (text !== last) {
        data.value = parseJson<T>(response.status, text);
        last = text;
      }
      if (keep) {
        remembered.delete(path);
        remembered.set(path, { text, data: data.value });
        if (remembered.size > REMEMBER) remembered.delete(remembered.keys().next().value as string);
      }
      error.value = null;
    } catch (failure) {
      if (!current()) return;
      error.value =
        failure instanceof ApiFailure ? failure : new ApiFailure(0, "network", "Couldn't reach the server.");
      last = undefined;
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
  { remember = true, fresh = !remember }: { remember?: boolean; fresh?: boolean } = {},
): Remote<T> {
  const epoch = identityEpoch.value;
  const state = useMemo(
    () => pollState<T>(path, epoch, remember, fresh),
    [epoch, remember, fresh, fresh ? path : null],
  );
  const address = useMemo(() => ({ path }), [path]);
  const current = useRef<typeof address | null>(address);
  current.current = address;

  async function refresh() {
    if (path) await state.refresh(path, () => current.current === address);
  }
  useEffect(() => {
    current.current = address;
    state.start(path);
    refresh();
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
