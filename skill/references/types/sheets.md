# Sheets

Use sheets for shared lists and small editable tables, such as a roster or review log.

Start with `artifacts init --type sheets --slug <slug>` and keep its free-form HTML page (`"kind": "prototype"`, `"device": "none"`). Do not swap it to a Markdown `"kind": "article"` page.

## Keep the grid plain

Start with a descriptive title, a short editing instruction and a single table.
Give each column one field and put its unit in the header. Put the first rows in
`#starting-cells` in `index.html`, or one realistic example row when people will fill
the sheet in. Readers see those until someone saves a cell; from then on the saved
sheet wins, and a new version doesn't change it. `fixtures/data.json` only feeds
`artifacts render`, so readers never see it. Put any source
or assumption beside the grid. Use literal values in this starter.

Use 28 px `--art-ui` for the title, 14 px semibold headers and 16 px cells.
Align text left and numbers right with tabular figures. Use consistent decimal
places, group thousands, show currency and percentages with their units, and
keep missing and zero distinct. Use `--art-card` for cells and `--art-sep`
for rules. Label read-only fields in words and use an outline for selection.

On desktop let the grid occupy the width. At 393 px scroll the grid horizontally
and keep row and column labels in view. Make cells at least 44 px tall on touch.
Use Tab and arrows for navigation, with Enter to finish an edit. Save edits
through `data.shared` and show save failures plainly. Use a numbered data schema
and fixtures as described in [Micro apps](../micro-apps.md).

Use stable `data-anchor` ids such as `cell-order-121-owner`. For a fixed blank
grid, `cell-a1` is enough. Use record ids when rows can be reordered.

## Make input and calculation roles visible

For a model, group inputs, calculations and outputs so a reader can follow
how a result is produced. Use the existing conventions when editing a
workbook. Preserve its tab names, column order, formulas and validation
unless the requested change calls for an edit there.

Use this key for a new model. Put it near the grid and mark roles with text
or editability as well as colour.

| Cell role                            | Treatment                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| Hard-coded input or scenario control | Blue text, such as `#174ea6` on a light cell. Label the editable range.                     |
| Formula                              | Black text on a light sheet. Use legible neutral ink on a dark sheet.                       |
| Link to another sheet                | Green text, such as `#137333` on a light cell. Name the source sheet in the legend or note. |
| Key assumption                       | Pale yellow fill, such as `#fff4cc`. Keep the input text readable and label the assumption. |

Bright yellow `#ffd84d` belongs to a person's mark in Artifacts. Use the
paler fill for assumptions. The model's blue input ink also has a different
role from the viewer's `#2b8cd6` attribution mark. Check both in context.

For a new fill-in grid, include a realistic example and explain the expected
format. On an existing sheet, use the designated input cells and follow
the sheet's established formatting. Keep calculated fields read-only in an
editable Artifacts grid. The literal-value starter needs no formula engine.

## Keep values and formatting distinct

Put currency and scale in the column heading, such as `Revenue (USD millions)`.
Set precision by the decision the numbers support. Use the same decimals
throughout a comparable column and right-align numeric cells.

| Value      | Display convention                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Year label | Store as text. Show `2026` with no thousands separator.                                                                |
| Currency   | Group thousands and keep the currency and scale visible in the header.                                                 |
| Zero       | Display `-` where the model uses this convention. Identify it as zero in the legend and keep the stored value numeric. |
| Negative   | Use parentheses, such as `(1,240)` or `(3.0%)`.                                                                        |
| Percentage | Store the fraction `0.15` and display `15.0%`.                                                                         |
| Multiple   | Use a format such as `6.2x`.                                                                                           |
| Missing    | Leave blank or use a distinct missing-data label. Explain which convention the grid uses.                              |

Apply formatting to formula results and inputs alike. Preserve enough
precision in storage to reproduce totals. Use one labelled assumption cell
per scenario lever and refer to it in calculations.

## Make every hard-coded value traceable

Put the source in a cell note, adjacent source column or a labelled
assumptions section linked from the grid. Include the publication or
dataset, period and the page or row range where relevant. For a value
supplied by the owner, record who supplied it and when. Label a planning
estimate as an assumption and state why it was chosen.

## Recalculate and check the model

Use formulas for derived values in a workbook and recalculate in the target
spreadsheet environment. Confirm there are zero formula errors. Check for
broken references, zero denominators, mismatched types and stale cached
values. Set an explicit result for a zero denominator based on what it
means, such as a missing rate when there were no eligible records.

Manually verify a few totals and test that changing one input updates the
expected outputs. Compare formulas across periods for a reference that
drifted or an accidental literal. Test blanks, zeros and negative inputs.
In an Artifacts grid, check the displayed results again after saving and
reloading. Check the keyboard path through editable and read-only cells.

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

- Check keyboard movement, save and reload an edit, verify numeric formats and test the grid scroll on a phone.
- Check stable comment anchors and file links.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
