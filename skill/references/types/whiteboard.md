# Whiteboard

Use a whiteboard to sketch, cluster ideas and map relationships on a native board.

## Arrange the board in groups

Give the board one question. Frame related ideas together and name each group
with a short heading. Use one thought per sticky and connectors for relationships
that are easy to read in a direction. Put the decision or open question in its
own frame. Read [Boards](../boards.md) for the native workflow. Create with
`artifacts board create`, read the draft, then edit and save by operation.

Use the board's system UI font (`--art-ui` in HTML), with roughly 28 px frame
titles and 18–20 px notes at natural size. Use a dark canvas with neutral paper
and high contrast ink. Keep one note style, and use plain labels for categories.

On desktop space groups so connectors can route between them. Keep the first
group easy to find and avoid a long row of tiny notes on a 393 px screen.
Use the native board's pan and zoom to reach details. In an HTML cover, keep
any controls keyboard reachable and give reading content a single column.

Keep native object ids when revising a board because they hold its comments.
On an HTML cover, use stable `data-anchor` ids such as `session-question`
on key content. Keep the frame id stable too.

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

- Read the latest draft, check that groups and arrows make sense at both widths, and confirm the checkpoint before marking feedback fixed.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
