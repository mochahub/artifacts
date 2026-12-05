# Data

Use data to explain a measurement and the decision it informs.

## Lead with the result

State the finding and reporting window. Put the headline numbers in a compact
row, then give each chart one message. Use a line for time and baseline-aligned
bars for comparisons. Label points or bars directly and write units with the
numbers. Use flat charts and limit any pie to three slices. Include the source,
measurement window and method where the reader can find them. Embed a snapshot
from the run in the page and keep credentials out of it.

Use 34 px `--art-serif` for the title, 32 px tabular values and 14–16 px
`--art-ui` labels. Group thousands, use a consistent precision, distinguish
missing data from zero, and include currency or percent units when applicable.
Use `--art-tx` for the main series and `--art-sep` for reference lines.
Use colour only when it carries meaning and pair it with labels or geometry.

On desktop put the charts side by side. At 393 px stack them and check that
labels and units fit. Expose the values as text for screen readers, and make
any detail available without hover. Keep any filter operable by keyboard.

Anchor each metric and chart with a semantic `data-anchor` such as
`intake-total` or `volume-by-team`. Keep the id when values change.

## Viewer rules

Artifacts' forbidden patterns override the upstream guidance. Avoid coloured
bars down card edges, sparkle icons, violet for agents, tinted pill labels,
frosted glass, gradient washes and middle dots between text. Use sentence case
and plain verbs. Yellow `#ffd84d` marks a person's input. Blue `#2b8cd6`
marks an agent's change.

Leave the bottom-right 72 × 72 px clear of content and controls for the viewer's
corner button. Put big files in Nextcloud or another sharing service and show
plain share links with meaningful names. Keep the files out of the bundle.

## Pre-publish checklist

- Reconcile totals to the snapshot, verify units and direct labels, and read both charts at phone width.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
