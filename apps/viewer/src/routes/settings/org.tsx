import type { OrgInfo } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { ChevronRight } from "lucide-preact";
import { api } from "../../api.ts";
import { Loaded } from "../../components/loaded.tsx";
import { PlaceholderRows } from "../../components/placeholder.tsx";
import { useAction } from "../../components/reauth.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { usePoll } from "../../poll.ts";
import { Frame } from "./frame.tsx";

const CHOICES = [
  {
    key: "defaultVisibility",
    label: "New artifact visibility",
    description: "Who can see newly published artifacts.",
    options: [
      ["org", "Organization"],
      ["me", "Only me"],
    ],
  },
  {
    key: "defaultProjectAccess",
    label: "New project access",
    description: "Who can open newly created projects.",
    options: [
      ["org", "Organization"],
      ["restricted", "Only people added"],
    ],
  },
  {
    key: "linkSharing",
    label: "Share links",
    description: "Let people share with anyone who has the link.",
    options: [
      [true, "On"],
      [false, "Off"],
    ],
  },
] as const;

type Choice = (typeof CHOICES)[number];

export function OrgSettings() {
  const org = usePoll<OrgInfo>("/api/org", 60_000);
  return (
    <Frame title="Organization">
      <Loaded from={[org]} value={org.data.value} placeholder={<PlaceholderRows rows={3} />}>
        {(body) => <Form body={body} refresh={org.refresh} />}
      </Loaded>
    </Frame>
  );
}

function Form({ body, refresh }: { body: OrgInfo; refresh(): Promise<void> }) {
  const name = useSignal<string | null>(null);
  const active = useSignal<Choice | null>(null);
  const setting = active.value;
  const close = () => {
    active.value = null;
  };
  const action = useAction({ after: refresh });
  const save = (json: unknown) => action.run(() => api("/api/org", { method: "PATCH", json }));
  return (
    <>
      {body.newVersion && (
        <p class="fn">
          Version {body.newVersion} is out. Run <code>artifacts upgrade --server</code> to move to it.
        </p>
      )}
      <label class="gh" for="org-name">
        Name
      </label>
      <input
        id="org-name"
        class="field"
        value={name.value ?? body.name}
        onInput={(e) => {
          name.value = e.currentTarget.value;
        }}
        onBlur={() => {
          if (name.value && name.value !== body.name) save({ name: name.value });
        }}
      />
      <div class="group">
        {CHOICES.map((choice) => (
          <button
            type="button"
            key={choice.key}
            class="li btn-li settings-choice"
            aria-haspopup="dialog"
            onClick={() => {
              active.value = choice;
            }}
          >
            <span class="tt">{choice.label}</span>
            <span class="settings-value">
              {choice.options.find(([value]) => value === body.settings[choice.key])?.[1]}
            </span>
            <ChevronRight class="chev" />
            <span class="ss">{choice.description}</span>
          </button>
        ))}
      </div>
      {setting && (
        <Sheet title={setting.label} onClose={close}>
          <div class="group settings-options" role="radiogroup" aria-label={setting.label}>
            {setting.options.map(([value, label]) => (
              <label class="li" key={label}>
                <input
                  type="radio"
                  name={setting.key}
                  checked={body.settings[setting.key] === value}
                  onChange={() => {
                    close();
                    save({ settings: { [setting.key]: value } });
                  }}
                />
                <span class="tt">{label}</span>
              </label>
            ))}
          </div>
        </Sheet>
      )}
      {action.error.value && <p class="err">{action.error.value}</p>}
      {action.sheet}
    </>
  );
}
