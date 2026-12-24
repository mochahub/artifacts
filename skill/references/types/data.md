# Data

Use data to explain a measurement and the decision it informs.

Start with `artifacts init --type data --slug <slug>` and keep its free-form HTML page (`"kind": "prototype"`, `"device": "none"`). Do not swap it to a Markdown `"kind": "article"` page.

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

## Match the chart to the question

Write the question in the reader's terms before picking a chart. Put the
answer in the chart heading and keep the time window and units nearby.
Start with a text value or a small table when people need exact lookup.

| Question                       | Chart                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| How did it change over time?   | Line chart with a chronological axis and breaks for missing observations.                                      |
| Which category is larger?      | Sorted horizontal bars on a common zero baseline. Keep meaningful category order when the categories have one. |
| How far is it from a target?   | Dot plot or bars with a clearly labelled target line and one common scale.                                     |
| What makes up the total?       | Stacked bar for a few categories, or a flat pie for at most three distinct slices of a meaningful whole.       |
| How are values distributed?    | Histogram with equal-width bins and the count or share on the vertical axis.                                   |
| Do two measures move together? | Scatter plot with one measure per axis. Label notable observations and describe the association carefully.     |

Use matching axes for charts meant to be compared. Give bars a common zero
baseline so length represents magnitude. Label reference lines with what they
mean. If leaders cluster tightly, a dot plot can reveal differences on a
clearly marked scale. Check that the comparable periods use the same
denominator and aggregation.

## Give the numbers typographic weight

Make the finding the strongest line on the page. In the metric row give the
number a clear size and weight advantage, with its name, unit and time window
within the same group. Use the kit scale above. Let the serif title and
tabular metric figures carry the hierarchy. Use spacing and weight to group
information and keep axis labels calm.

Use a consistent number treatment across cards, charts and the accessible
values. Write `2026` as a year label. Put currency and scale in a title or
table header such as `Cost (CAD thousands)`. Use thousands separators and a
consistent number of decimal places for comparable measures. Format negative
values with parentheses and show a model zero as `-` in a summary table
with a note that the dash means zero. On chart axes and direct chart labels
show zero explicitly. Label missing observations as unavailable and leave a
gap where a missing value would otherwise imply continuity.

## Show what drives the result

Highlight the bar, line or point that supports the claim (`"claim": true` in the
starter's snapshot). Keep comparison series subdued but legible and use direct labels, patterns or line styles
so the distinction survives without colour. Simplify gridlines, preserve
the reading order and add only annotations that explain a change or boundary.

Put source, refresh date, coverage and method with the snapshot. State the
denominator for rates, whether the latest period is complete, and which
filters are active. Surface a sample-size change or definition change where
it affects interpretation. Make a filtered heading or caption describe the
data currently shown.

Place an accessible table or text summary beside complex charts. Give a
keyboard user access to values, filters and reset. Keep the reading order
meaningful when side-by-side charts stack. Test that long category names
wrap and units stay with their values.

## Verify against the snapshot

Check each headline figure against its source and recompute a representative
rate or aggregate. Check both ends of the reporting window and any category
whose values changed sharply. Compare chart points to the accessible values.

Exercise a typical filter and a filter with no results. Keep the empty result
label distinct from a measured zero. Check that values, units, labels and the
reporting period agree after every filter change. Inspect the rendered charts
on desktop and phone, especially direct labels near edges and low-contrast
reference marks.

## Viewer rules

Artifacts' forbidden patterns override the upstream guidance. Avoid coloured
bars down card edges, sparkle icons, violet for agents, tinted pill labels,
frosted glass, gradient washes, middle dots between text and arrows after link
text. Use sentence case and plain verbs. Yellow `#ffd84d` marks a person's input. Blue `#2b8cd6`
marks an agent's change.

The viewer's bar sits above the page and nothing of the viewer's lies over it, so
the whole frame is the page's. The viewer lists no pages: when the artifact has
several, link them from the pages themselves. Put big files in Nextcloud or another
sharing service and link to them with meaningful names: a link to another site
opens in a new tab. Keep the files out of the bundle.

## Pre-publish checklist

- Reconcile totals to the snapshot, verify units and direct labels, and read both charts at phone width.
- Check stable comment anchors and file links.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
