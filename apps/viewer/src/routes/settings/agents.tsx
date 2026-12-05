import type { Connector } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { del, message } from "../../api.ts";
import { plural } from "../../format.ts";
import { usePoll } from "../../poll.ts";
import { Frame } from "./frame.tsx";

export function Agents() {
  const machines = usePoll<Connector[]>("/api/connectors", 15_000);
  const revoking = useSignal<string | null>(null);
  const error = useSignal<string | null>(null);
  async function revoke(id: string) {
    revoking.value = id;
    error.value = null;
    try {
      await del(`/api/connectors/${id}`);
      await machines.refresh();
    } catch (failure) {
      error.value = message(failure);
    } finally {
      revoking.value = null;
    }
  }

  return (
    <Frame title="Agents">
      <h2 class="gh">T3 machines</h2>
      <div class="group">
        {machines.loading && <p class="li">Loading machines…</p>}
        {machines.data.value?.length === 0 && <p class="li">No machines connected</p>}
        {machines.data.value?.map((machine) => (
          <div class="li" key={machine.id}>
            <div class="grow" style="min-width:0;overflow-wrap:anywhere">
              <div class="tt">{machine.label}</div>
              <div class="ss">
                {machine.online ? "Online" : "Asleep"}, {plural(machine.projects.length, "project")}
              </div>
            </div>
            <button
              type="button"
              class="btn soft"
              disabled={revoking.value !== null}
              onClick={() => revoke(machine.id)}
            >
              {revoking.value === machine.id ? "Revoking…" : "Revoke"}
            </button>
          </div>
        ))}
      </div>
      {(error.value || machines.error.value) && (
        <p class="err" role="alert">
          {error.value ?? machines.error.value?.message}
        </p>
      )}
      <h2 class="gh">Any other agent</h2>
      <div class="group">
        <div class="li">
          <div class="grow">
            <div class="tt">Install the MCP connection</div>
            <code>artifacts mcp install</code>
          </div>
        </div>
        <div class="li">
          <div class="grow" style="min-width:0;overflow-wrap:anywhere">
            <div class="tt">MCP URL</div>
            <code>{location.origin}/api/mcp</code>
          </div>
        </div>
      </div>
    </Frame>
  );
}
