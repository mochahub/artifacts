import type { Artifact, DeliveryState, T3Ref } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { createPortal } from "preact/compat";
import { useEffect } from "preact/hooks";
import { api, message, post } from "../api.ts";
import { usePoll } from "../poll.ts";
import { me } from "../session.ts";
import { useDesktop } from "./desktop.ts";
import { Sheet } from "./sheet.tsx";
import "./deliveries.css";

type Candidate = T3Ref & { title: string; machine: string | null; home: boolean };
type Picker = "change" | "asking";

function ThreadPicker({
  picker,
  base,
  asking,
  busy,
  error,
  close,
  choose,
}: {
  picker: Picker;
  base: string;
  asking: DeliveryState["asking"];
  busy: boolean;
  error: string | null;
  close(): void;
  choose(choice: T3Ref | { threadId: string }): void;
}) {
  const remote = usePoll<Candidate[]>(picker === "change" ? `${base}/home/candidates` : null, 60_000);
  const desktop = useDesktop();
  useEffect(() => {
    if (desktop) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      close();
    }
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [close, desktop]);
  const candidates =
    picker === "change"
      ? (remote.data.value ?? []).map(({ environmentId, threadId, title, machine, home }) => ({
          ref: { environmentId, threadId },
          title,
          detail: home ? [machine, "Current thread"].filter(Boolean).join(", ") : machine,
        }))
      : (asking?.candidates ?? []).map(({ threadId, title, reason }) => ({
          ref: { threadId },
          title,
          detail: reason,
        }));

  return createPortal(
    <div class="delivery-picker">
      <Sheet title={picker === "change" ? "Where comments go" : "Choose a thread"} onClose={close}>
        <div class="delivery-options group">
          {remote.loading && <p class="li">Loading threads…</p>}
          {remote.error.value && (
            <p class="li err" role="alert">
              {remote.error.value.message}
            </p>
          )}
          {candidates.map(({ ref, title, detail }) => (
            <button
              type="button"
              class="li btn-li"
              key={JSON.stringify(ref)}
              disabled={busy}
              onClick={() => choose(ref)}
            >
              <span class="grow">
                <span class="tt">{title || ref.threadId}</span>
                {detail && <span class="ss">{detail}</span>}
              </span>
            </button>
          ))}
          <button type="button" class="li btn-li" disabled={busy} onClick={() => choose({ threadId: "new" })}>
            A new thread, linked to the old one
          </button>
          <button
            type="button"
            class="li btn-li"
            disabled={busy}
            onClick={() => choose({ threadId: "none" })}
          >
            No agent
          </button>
        </div>
        {error && (
          <p class="err" role="alert">
            {error}
          </p>
        )}
      </Sheet>
    </div>,
    document.body,
  );
}

export function DeliveryRows({ artifact, menu }: { artifact: Artifact; menu?: boolean }) {
  const item = menu ? { role: "menuitem" as const, tabIndex: -1 } : undefined;
  const base = `/api/artifacts/${artifact.id}`;
  const remote = usePoll<DeliveryState>(me.value ? `${base}/deliveries` : null, 10_000);
  const picker = useSignal<Picker | null>(null);
  const busy = useSignal(false);
  const error = useSignal<string | null>(null);
  const state = remote.loading ? null : remote.data.value;
  const person = me.value;
  if (!person || !state || (!state.home && !state.connected)) return null;

  const { home, pending, held, asking } = state;
  const canChange = artifact.permissions.comment && !artifact.archivedAt;
  const canRelease = canChange && ["owner", "admin", "member"].includes(person.role);
  const close = () => {
    picker.value = null;
    error.value = null;
  };
  async function run(action: () => Promise<unknown>) {
    busy.value = true;
    error.value = null;
    try {
      await action();
      await remote.refresh();
      close();
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = false;
    }
  }
  const thread = home?.title || "T3 thread";
  const waiting = pending?.status === "waiting" || (home && !home.online && pending);
  const due = pending && new Date(pending.readyAt);
  const deliveryTime =
    due && due.getTime() > Date.now()
      ? `Sends at ${due.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : "Ready to send";

  return (
    <div class="group delivery-rows" role={menu ? "group" : undefined}>
      <div class="li delivery-destination">
        <div
          class="grow"
          title={
            menu && home ? `Comments go to ${thread}${home.machine ? ` on ${home.machine}` : ""}` : undefined
          }
        >
          <div class="tt">Comments go to</div>
          <div class="ss">
            {home?.link ? (
              <a {...item} href={home.link} target="_blank" rel="noreferrer">
                {thread}
              </a>
            ) : home ? (
              thread
            ) : (
              "No thread selected"
            )}
            {home?.machine && ` on ${home.machine}`}
          </div>
        </div>
        {canChange && (
          <button
            type="button"
            class="btn soft"
            {...item}
            disabled={busy.value}
            onClick={() => {
              picker.value = "change";
            }}
          >
            Change
          </button>
        )}
      </div>
      {pending && (pending.count > 0 || waiting) && (
        <div class="li">
          <div class="grow">
            {pending.count > 0 && (
              <div class="tt">
                {pending.count} new {pending.count === 1 ? "comment" : "comments"}
              </div>
            )}
            <div class="ss">{waiting ? `Waiting for ${home?.machine ?? "a T3 machine"}` : deliveryTime}</div>
          </div>
          {canChange && pending.count > 0 && pending.status === "pending" && (
            <button
              type="button"
              class="btn soft"
              {...item}
              disabled={busy.value}
              onClick={() => run(() => post(`${base}/deliveries/send`))}
            >
              Send now
            </button>
          )}
        </div>
      )}
      {held && (
        <div class="li">
          <div class="grow tt">
            {held.count} guest {held.count === 1 ? "comment" : "comments"}
          </div>
          {canRelease && (
            <button
              type="button"
              class="btn soft"
              {...item}
              disabled={busy.value}
              onClick={() => run(() => post(`${base}/deliveries/${held.id}/release`))}
            >
              Send to the agent
            </button>
          )}
        </div>
      )}
      {asking && (
        <div class="li">
          <div class="grow tt">The agent needs a thread</div>
          {canChange && (
            <button
              type="button"
              class="btn soft"
              {...item}
              disabled={busy.value}
              onClick={() => {
                picker.value = "asking";
              }}
            >
              Choose
            </button>
          )}
        </div>
      )}
      {error.value && !picker.value && (
        <p class="li err" role="alert">
          {error.value}
        </p>
      )}
      {picker.value && (
        <ThreadPicker
          picker={picker.value}
          base={base}
          asking={asking}
          busy={busy.value}
          error={error.value}
          close={close}
          choose={(choice) =>
            run(() =>
              picker.value === "asking" && asking
                ? post(`${base}/deliveries/${asking.id}/answer`, { threadId: choice.threadId })
                : api(`${base}/home`, { method: "PUT", json: choice }),
            )
          }
        />
      )}
    </div>
  );
}
