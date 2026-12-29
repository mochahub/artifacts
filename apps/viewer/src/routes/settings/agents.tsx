import type { Connector } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { api, del, message } from "../../api.ts";
import { InstallGuide } from "../../components/install-guide.tsx";
import { ago, plural } from "../../format.ts";
import { usePoll } from "../../poll.ts";
import { Frame } from "./frame.tsx";
import "./agents.css";

const platforms: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

export function Agents() {
  const machines = usePoll<Connector[]>("/api/connectors", 15_000);
  const revoking = useSignal<string | null>(null);
  const error = useSignal<string | null>(null);
  const choosing = useSignal<string | null>(null);
  async function change(busy: typeof revoking, id: string, work: () => Promise<unknown>) {
    busy.value = id;
    error.value = null;
    try {
      await work();
      await machines.refresh();
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = null;
    }
  }
  const revoke = (id: string) => change(revoking, id, () => del(`/api/connectors/${id}`));
  const useFirst = (id: string) =>
    change(choosing, id, () => api(`/api/connectors/${id}/first`, { method: "PUT" }));
  const several = (machines.data.value?.length ?? 0) > 1;

  return (
    <Frame title="Agents">
      <section class="agent-topology" aria-labelledby="t3-machines">
        <h2 class="gh" id="t3-machines">
          T3 machines
        </h2>
        <p class="ss">
          Connectors on your machines poll Artifacts over HTTPS and deliver jobs to local T3 threads.
        </p>
        <div class="agent-node">
          <div class="tt">Artifacts server</div>
          <div class="ss">{location.host}</div>
        </div>
        {machines.loading && <p class="ss">Loading machines…</p>}
        {machines.data.value?.length === 0 && (
          <p class="ss">
            No machines registered. Run <code>artifacts connect t3</code> on a machine signed in to Artifacts.
          </p>
        )}
        {!!machines.data.value?.length && (
          <ul class="agent-branches">
            {machines.data.value.map((machine) => (
              <li class="agent-branch" key={machine.id}>
                <div class="agent-node">
                  <details>
                    <summary>
                      <span class="tt">{machine.label}</span>
                      <span class="ss">
                        {machine.online ? "Online" : "Offline"},{" "}
                        {platforms[machine.platform] ?? machine.platform}
                        {", "}
                        {plural(machine.projects.length, "project")}
                      </span>
                      {several && machine.first && <span class="ss">Used first for agent jobs</span>}
                      {machine.runsJobs === false && (
                        <span class="ss agent-old">
                          Can't run agent jobs yet. Run <code>artifacts upgrade</code> there and restart the
                          connector.
                        </span>
                      )}
                    </summary>
                    <dl class="agent-facts">
                      <dt>Last heartbeat</dt>
                      <dd>
                        <time
                          dateTime={machine.lastSeenAt}
                          title={new Date(machine.lastSeenAt).toLocaleString()}
                        >
                          {ago(machine.lastSeenAt)}
                        </time>
                      </dd>
                      <dt>Server endpoint</dt>
                      <dd>{machine.serverOrigin ?? "Awaiting endpoint report"}</dd>
                      <dt>Connector version</dt>
                      <dd>{machine.version}</dd>
                      <dt>T3 environment</dt>
                      <dd>
                        <code>{machine.environmentId}</code>
                      </dd>
                      {machine.projects.length > 0 && (
                        <>
                          <dt>Projects</dt>
                          <dd>{machine.projects.map(({ name }) => name).join(", ")}</dd>
                        </>
                      )}
                    </dl>
                    <button
                      type="button"
                      class="btn soft fit"
                      disabled={revoking.value !== null}
                      onClick={() => revoke(machine.id)}
                      aria-label={`Revoke ${machine.label}`}
                    >
                      {revoking.value === machine.id ? "Revoking…" : "Revoke"}
                    </button>
                  </details>
                  {several && machine.runsJobs && !machine.first && (
                    <button
                      type="button"
                      class="btn soft fit"
                      disabled={choosing.value !== null}
                      onClick={() => useFirst(machine.id)}
                      aria-label={`Use ${machine.label} first`}
                    >
                      Use first
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {(error.value || machines.error.value) && (
          <p class="err" role="alert">
            {error.value ?? machines.error.value?.message}
          </p>
        )}
      </section>
      <InstallGuide />
    </Frame>
  );
}
