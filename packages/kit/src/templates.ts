// The starter templates, as text imports, because the CLI is one compiled binary and the MCP serves them.
// A test checks this against the folders.

import caseStudyArtifactJson from "./templates/case-study/artifact.json.txt" with { type: "text" };
import caseStudyBoardsCoverHtml from "./templates/case-study/boards/cover.html" with { type: "text" };
import caseStudyDocMd from "./templates/case-study/doc.md" with { type: "text" };
import caseStudyStyleCss from "./templates/case-study/style.css" with { type: "text" };
import designReviewArtifactJson from "./templates/design-review/artifact.json.txt" with { type: "text" };
import designReviewBoardsJourneyHtml from "./templates/design-review/boards/journey.html" with {
  type: "text",
};
import designReviewBoardsVariantsHtml from "./templates/design-review/boards/variants.html" with {
  type: "text",
};
import designReviewStyleCss from "./templates/design-review/style.css" with { type: "text" };
import prdArtifactJson from "./templates/prd/artifact.json.txt" with { type: "text" };
import prdBoardsCoverHtml from "./templates/prd/boards/cover.html" with { type: "text" };
import prdDocMd from "./templates/prd/doc.md" with { type: "text" };
import prdStyleCss from "./templates/prd/style.css" with { type: "text" };
import presentationArtifactJson from "./templates/presentation/artifact.json.txt" with { type: "text" };
import presentationBoardsDeckHtml from "./templates/presentation/boards/deck.html" with { type: "text" };
import presentationStyleCss from "./templates/presentation/style.css" with { type: "text" };
import researchReportArtifactJson from "./templates/research-report/artifact.json.txt" with { type: "text" };
import researchReportBoardsCoverHtml from "./templates/research-report/boards/cover.html" with {
  type: "text",
};
import researchReportDocMd from "./templates/research-report/doc.md" with { type: "text" };
import researchReportStyleCss from "./templates/research-report/style.css" with { type: "text" };
import rfcArtifactJson from "./templates/rfc/artifact.json.txt" with { type: "text" };
import rfcBoardsCoverHtml from "./templates/rfc/boards/cover.html" with { type: "text" };
import rfcDocMd from "./templates/rfc/doc.md" with { type: "text" };
import rfcStyleCss from "./templates/rfc/style.css" with { type: "text" };
import dataTypeManifest from "./templates/types/data/artifact.json";
import dataTypeHtml from "./templates/types/data/index.html" with { type: "text" };
import dataTypeScript from "./templates/types/data/page.js" with { type: "text" };
import dataTypeStyle from "./templates/types/data/style.css" with { type: "text" };
import designTypeManifest from "./templates/types/design/artifact.json";
import designTypeHtml from "./templates/types/design/index.html" with { type: "text" };
import designTypeStyle from "./templates/types/design/style.css" with { type: "text" };
import docsTypeManifest from "./templates/types/docs/artifact.json";
import docsTypeHtml from "./templates/types/docs/index.html" with { type: "text" };
import docsTypeStyle from "./templates/types/docs/style.css" with { type: "text" };
import sheetsTypeManifest from "./templates/types/sheets/artifact.json";
import sheetsTypeFixtures from "./templates/types/sheets/fixtures/data.json";
import sheetsTypeHtml from "./templates/types/sheets/index.html" with { type: "text" };
import sheetsTypeScript from "./templates/types/sheets/page.js" with { type: "text" };
import sheetsTypeStyle from "./templates/types/sheets/style.css" with { type: "text" };
import slidesTypeManifest from "./templates/types/slides/artifact.json";
import slidesTypeHtml from "./templates/types/slides/index.html" with { type: "text" };
import slidesTypeScript from "./templates/types/slides/page.js" with { type: "text" };
import slidesTypeStyle from "./templates/types/slides/style.css" with { type: "text" };
import whiteboardTypeManifest from "./templates/types/whiteboard/artifact.json";
import whiteboardTypeHtml from "./templates/types/whiteboard/index.html" with { type: "text" };
import whiteboardTypeStyle from "./templates/types/whiteboard/style.css" with { type: "text" };
import weeklyStatusArtifactJson from "./templates/weekly-status/artifact.json.txt" with { type: "text" };
import weeklyStatusBoardsCoverHtml from "./templates/weekly-status/boards/cover.html" with { type: "text" };
import weeklyStatusDocMd from "./templates/weekly-status/doc.md" with { type: "text" };
import weeklyStatusStyleCss from "./templates/weekly-status/style.css" with { type: "text" };

// Bun types an .html import as a page bundle, but `type: "text"` makes it a string.
export const TEMPLATES = {
  "design-review": {
    "artifact.json": designReviewArtifactJson,
    "boards/journey.html": designReviewBoardsJourneyHtml,
    "boards/variants.html": designReviewBoardsVariantsHtml,
    "style.css": designReviewStyleCss,
  },
  presentation: {
    "artifact.json": presentationArtifactJson,
    "boards/deck.html": presentationBoardsDeckHtml,
    "style.css": presentationStyleCss,
  },
  "case-study": {
    "artifact.json": caseStudyArtifactJson,
    "boards/cover.html": caseStudyBoardsCoverHtml,
    "doc.md": caseStudyDocMd,
    "style.css": caseStudyStyleCss,
  },
  prd: {
    "artifact.json": prdArtifactJson,
    "boards/cover.html": prdBoardsCoverHtml,
    "doc.md": prdDocMd,
    "style.css": prdStyleCss,
  },
  rfc: {
    "artifact.json": rfcArtifactJson,
    "boards/cover.html": rfcBoardsCoverHtml,
    "doc.md": rfcDocMd,
    "style.css": rfcStyleCss,
  },
  "research-report": {
    "artifact.json": researchReportArtifactJson,
    "boards/cover.html": researchReportBoardsCoverHtml,
    "doc.md": researchReportDocMd,
    "style.css": researchReportStyleCss,
  },
  "weekly-status": {
    "artifact.json": weeklyStatusArtifactJson,
    "boards/cover.html": weeklyStatusBoardsCoverHtml,
    "doc.md": weeklyStatusDocMd,
    "style.css": weeklyStatusStyleCss,
  },
} as unknown as Record<string, Record<string, string>>;

/** What a template's artifact.json says until someone writes their own. */
export const TEMPLATE_SUMMARY =
  "Replace this: say what this holds and why it mattered, in up to 280 characters.";

/** The free-form type starters. Whiteboard opens with a native board workflow. */
export const TYPE_STARTERS = {
  docs: {
    "artifact.json": `${JSON.stringify(docsTypeManifest, null, 2)}\n`,
    "index.html": docsTypeHtml as unknown as string,
    "style.css": docsTypeStyle,
  },
  slides: {
    "artifact.json": `${JSON.stringify(slidesTypeManifest, null, 2)}\n`,
    "index.html": slidesTypeHtml as unknown as string,
    "style.css": slidesTypeStyle,
    "page.js": slidesTypeScript,
  },
  sheets: {
    "artifact.json": `${JSON.stringify(sheetsTypeManifest, null, 2)}\n`,
    "index.html": sheetsTypeHtml as unknown as string,
    "style.css": sheetsTypeStyle,
    "page.js": sheetsTypeScript,
    "fixtures/data.json": `${JSON.stringify(sheetsTypeFixtures, null, 2)}\n`,
  },
  design: {
    "artifact.json": `${JSON.stringify(designTypeManifest, null, 2)}\n`,
    "index.html": designTypeHtml as unknown as string,
    "style.css": designTypeStyle,
  },
  data: {
    "artifact.json": `${JSON.stringify(dataTypeManifest, null, 2)}\n`,
    "index.html": dataTypeHtml as unknown as string,
    "style.css": dataTypeStyle,
    "page.js": dataTypeScript,
  },
  whiteboard: {
    "artifact.json": `${JSON.stringify(whiteboardTypeManifest, null, 2)}\n`,
    "index.html": whiteboardTypeHtml as unknown as string,
    "style.css": whiteboardTypeStyle,
  },
};
