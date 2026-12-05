# Sheets

Use sheets for shared lists and small editable tables, such as a roster or review log.

## Keep the grid plain

Start with a descriptive title, a short editing instruction and a single table.
Give each column one field and put its unit in the header. Include one realistic
example row when starting a blank sheet for people to fill in. Put any source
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

- Check keyboard movement, save and reload an edit, verify numeric formats and test the grid scroll on a phone.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
