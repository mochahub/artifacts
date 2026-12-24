import type { Artifact, Compare, VersionDetail } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { ChevronLeft } from "lucide-preact";
import { useLocation, useRoute } from "preact-iso";
import { useArtifactAddress } from "../components/artifact-address.ts";
import { ArtifactShell } from "../components/artifact-shell.tsx";
import { Gate, Loaded } from "../components/loaded.tsx";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { plural } from "../format.ts";
import { artifactApi, artifactHref, renderUrl } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { me } from "../session.ts";
import { useTitle } from "../title.ts";
import { frameNamed, frameRows, type Row, sectionRows } from "./compare-names.ts";

type Mode = "side" | "swipe" | "changes";

const MODES: [Mode, string][] = [
  ["side", "Side by side"],
  ["swipe", "Swipe"],
  ["changes", "Changes"],
];

function FrameDiff({
  artifactId,
  name,
  frame,
  size,
  from,
  to,
  mode,
  note,
}: {
  artifactId: string;
  name: string;
  frame: Compare["frames"]["regions"][string];
  /** Each picture's width and height, so its place is there before it is. */
  size: { before?: string; after?: string };
  from: number;
  to: number;
  mode: Mode;
  note?: string;
}) {
  const split = useSignal(50);
  const before = (
    <img
      src={renderUrl(artifactId, frame.before)}
      alt={`${name}, v${from}`}
      style={{ aspectRatio: size.before }}
    />
  );
  const after = (
    <img
      src={renderUrl(artifactId, frame.after)}
      alt={`${name}, v${to}`}
      style={{ aspectRatio: size.after }}
    />
  );
  return (
    <figure class="diff">
      <figcaption>
        {name}
        {note && <p class="note">{note}</p>}
      </figcaption>
      <div class={mode === "changes" ? "sides one" : "sides"} aria-hidden="true">
        {mode !== "changes" && <span>v{from}</span>}
        <span>v{to}</span>
      </div>
      {mode === "side" && (
        <div class="pair">
          {before}
          {after}
        </div>
      )}
      {mode === "swipe" && (
        <div class="swipe">
          {after}
          <div class="over" style={{ clipPath: `inset(0 ${100 - split.value}% 0 0)` }}>
            {before}
          </div>
          <span class="line" style={{ left: `${split.value}%` }} />
          <input
            type="range"
            min="0"
            max="100"
            aria-label={`v${from} and v${to}`}
            value={split.value}
            onInput={(event) => {
              split.value = Number(event.currentTarget.value);
            }}
          />
        </div>
      )}
      {mode === "changes" && (
        <div class="marked">
          {after}
          {frame.regions.map((region, index) => (
            <span
              class="region"
              key={`${region.x}:${region.y}`}
              style={{
                left: `${region.x * 100}%`,
                top: `${region.y * 100}%`,
                width: `${region.w * 100}%`,
                height: `${region.h * 100}%`,
              }}
            >
              <b>{index + 1}</b>
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

function Rows({ title, rows }: { title: string; rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <>
      <span class="gh">{title}</span>
      <div class="group">
        {rows.map((row) => (
          <div class="li" key={row.id}>
            <div class="grow">
              <div class="tt">{row.title}</div>
              <div class="ss">
                {row.page !== row.title && row.page}
                {row.page !== row.title && row.parts > 1 && ", "}
                {row.parts > 1 && plural(row.parts, "part")}
              </div>
            </div>
            <span class="word agent">{row.word}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** What changed between two versions: the lists by content hash, and the frames themselves (board 02). */
export function ComparePage() {
  const { params } = useRoute();
  const { query } = useLocation();
  const project = params.project ?? "";
  const slug = params.artifact ?? "";
  const from = Number(query.from);
  const to = Number(query.to);
  const mode = useSignal<Mode>("side");
  const remote = usePoll<Artifact>(artifactApi({ project, slug }), 60_000);
  const artifact = remote.loading ? null : remote.data.value;
  useArtifactAddress(artifact, project, slug);
  useTitle(`v${from} and v${to}`, artifact?.title);

  const base = artifact && `/api/artifacts/${artifact.id}`;
  const compare = usePoll<Compare>(base && `${base}/compare?from=${from}&to=${to}`, 3_600_000);
  // For the names people gave things. Without them the page still says what changed, by its ids.
  const before = usePoll<VersionDetail>(base && `${base}/versions/${from}`, 3_600_000);
  const after = usePoll<VersionDetail>(base && `${base}/versions/${to}`, 3_600_000);
  const named = !before.loading && !after.loading;
  const page = (
    <Gate from={[remote, compare]}>
      <Loaded
        from={[remote, compare]}
        value={
          artifact && compare.data.value && !compare.loading && named
            ? { artifact, compare: compare.data.value }
            : null
        }
        placeholder={<PlaceholderPage />}
        failed={(retry) => (
          <main class="screen">
            <LoadFailed retry={retry} />
          </main>
        )}
      >
        {({ artifact, compare }) => (
          <Changes
            artifact={artifact}
            from={from}
            to={to}
            compare={compare}
            before={before.data.value?.pages}
            after={after.data.value?.pages}
            mode={mode.value}
            onMode={(next) => {
              mode.value = next;
            }}
          />
        )}
      </Loaded>
    </Gate>
  );
  // Nobody signed in, and nothing here for them: there is nothing to put in a bar (routes/artifact.tsx).
  if (!me.value && !artifact && !remote.loading) return page;
  return (
    <ArtifactShell
      place={artifact && { space: artifact, title: artifact.title }}
      path={artifactHref({ project, slug })}
    >
      {page}
    </ArtifactShell>
  );
}

const ratio = ({ w, h }: { w?: number; h?: number }) => (w && h ? `auto ${w} / ${h}` : undefined);

function Changes({
  artifact,
  from,
  to,
  compare,
  before,
  after,
  mode,
  onMode,
}: {
  artifact: Artifact;
  from: number;
  to: number;
  compare: Compare;
  before?: VersionDetail["pages"];
  after?: VersionDetail["pages"];
  mode: Mode;
  onMode(mode: Mode): void;
}) {
  const nothing = [compare.frames, compare.blocks].every(
    (c) => c.added.length + c.removed.length + c.changed.length === 0,
  );
  const { notes } = compare;
  const changed = Object.entries(compare.frames.regions);
  return (
    <main class="main">
      <a class="back" href={artifactHref(artifact)}>
        <ChevronLeft />
        {artifact.title}
      </a>
      <h1 class="h1 m">
        v{from} and v{to}
      </h1>
      {nothing && <div class="empty">No differences.</div>}
      {changed.length > 0 && (
        <div class="seg">
          {MODES.map(([value, label]) => (
            <button type="button" key={value} aria-pressed={mode === value} onClick={() => onMode(value)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {changed.map(([name, frame]) => {
        const now = frameNamed(name, after, before);
        return (
          <FrameDiff
            key={name}
            artifactId={artifact.id}
            name={now.title}
            frame={frame}
            size={{ before: ratio(frameNamed(name, before)), after: ratio(now) }}
            from={from}
            to={to}
            mode={mode}
            note={notes[name] ?? notes[name.split("/").at(-1) as string]}
          />
        );
      })}
      <Rows title="Frames" rows={frameRows(compare.frames, before, after)} />
      <Rows title="Sections" rows={sectionRows(compare.blocks, before, after)} />
    </main>
  );
}
