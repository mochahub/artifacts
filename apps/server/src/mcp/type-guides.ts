import type { ArtifactType } from "@artifacts/schema";
import data from "../../../../skill/references/types/data.md" with { type: "text" };
import design from "../../../../skill/references/types/design.md" with { type: "text" };
import docs from "../../../../skill/references/types/docs.md" with { type: "text" };
import sheets from "../../../../skill/references/types/sheets.md" with { type: "text" };
import slides from "../../../../skill/references/types/slides.md" with { type: "text" };
import whiteboard from "../../../../skill/references/types/whiteboard.md" with { type: "text" };

export const TYPE_GUIDES: Record<ArtifactType, string> = { docs, slides, sheets, design, data, whiteboard };
