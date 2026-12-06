import type { ArtifactType } from "@artifacts/schema";
import { BarChart3, FileText, Palette, Presentation, Shapes, Table } from "lucide-preact";

export const TYPES = {
  docs: { label: "Docs", Icon: FileText, square: "#1f3b66", ink: "#9cc3ff" },
  slides: { label: "Slides", Icon: Presentation, square: "#6b2b16", ink: "#ffb48c" },
  sheets: { label: "Sheets", Icon: Table, square: "#1c4a29", ink: "#93dca0", beta: true },
  design: { label: "Design", Icon: Palette, square: "#34306f", ink: "#c4bdff" },
  data: { label: "Data", Icon: BarChart3, square: "#6c2020", ink: "#ffa3a3" },
  whiteboard: { label: "Whiteboard", Icon: Shapes, square: "#5b1d3d", ink: "#ffadd0", beta: true },
} satisfies Record<
  ArtifactType,
  { label: string; Icon: typeof FileText; square: string; ink: string; beta?: boolean }
>;

const typeKeys = Object.keys(TYPES) as ArtifactType[];

export function TypeIcon({ type }: { type?: ArtifactType | null }) {
  const entry = type ? TYPES[type] : null;
  const Icon = entry?.Icon ?? FileText;
  return (
    <span
      class="kind type-icon"
      style={{ backgroundColor: entry?.square, color: entry?.ink }}
      aria-hidden="true"
    >
      <Icon />
    </span>
  );
}

export function TypeTiles({ choose }: { choose(type: ArtifactType): void }) {
  return (
    <div class="type-tiles">
      {typeKeys.map((type) => {
        const { Icon, label, square } = TYPES[type];
        return (
          <button type="button" key={type} onClick={() => choose(type)}>
            <span class="type-tile-square" style={{ backgroundColor: square }} aria-hidden="true">
              <Icon />
            </span>
            <span>{label}</span>
            {"beta" in TYPES[type] && <span class="type-tile-beta">Beta</span>}
          </button>
        );
      })}
    </div>
  );
}

export function TypeFilters({ value, choose }: { value: string; choose(value: string): void }) {
  return (
    <fieldset class="type-filters" aria-label="Filter by type">
      {["", ...typeKeys, "untyped"].map((type) => (
        <button key={type} type="button" aria-pressed={type === value} onClick={() => choose(type)}>
          {type === "" ? "All types" : type === "untyped" ? "Plain page" : TYPES[type as ArtifactType].label}
        </button>
      ))}
    </fieldset>
  );
}
