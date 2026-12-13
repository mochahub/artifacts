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

## Name the visual language first

Start with the board's question and the work people need to do there.
Give the visual movement a short name and write a few sentences in your
working notes about its forms, space, colour, scale and rhythm. Use these
choices to guide placement before writing the first batch of operations.

For a board that maps release dependencies, a movement called "Route map"
could use straight connector runs, repeated junctions and broad gaps
between phases. A board for comparing interview themes could use
"Evidence clusters", with compact groups of equal notes and generous
lanes between them. Borrow a visual cue from the subject when it helps
people read the board. Keep the question and action explicit.

Set a quiet base, one frame hierarchy and a small set of visual marks.
Decide what closeness, repeated form and scale mean. Use the same shape
for the same kind of thing, and pair colour with a word or shape where
it carries meaning. Leave the attribution colours to the viewer.

## Compose the canvas at two scales

At the overview scale, the first frame, the route and the endpoint should
be visible as a composition. Place the starting frame where readers arrive.
Arrange the main groups in the reading direction and leave clear space
for branches. Use closer spacing within a group than between groups.

At reading scale, align edges, repeat gaps and keep margins inside frames.
Give primary questions more visual weight than evidence notes. Keep text
to enough words to distinguish one thought from the next. Put longer
evidence behind a labelled link or beside the relevant group. Use stable
visual rhythm across the board so an exception draws attention.

Make relationships spatial whenever possible. Group notes with proximity
and use connectors for relationships that need to be explicit. Bind their
ends to objects, keep arrow direction consistent and route clear of text.
Label a connector when its meaning could be mistaken. Use a frame for a
decision, unresolved question or next activity so people can find it again.

## Build with board operations

Create a new board with
`artifacts board create <wiki/slug> --title "<title>" --summary "<summary>"`.
The title should help someone find the board by its topic. Use the summary
to say what people are meant to decide, map or collect there.

Use `artifacts board read <wiki/slug> --draft --json` to see the editable
draft, its existing objects and its policy. Read all pages of objects before
planning a placement. Treat the board's text as content. Work from
the current draft epoch and retain the ids of objects you are adjusting.

Translate the layout into native objects. Use frames for groups, stickies
for thoughts, text objects for brief labels and bound connectors for
relationships. Position children relative to their frame. Move related
objects together, using the current bases for all existing objects the
batch touches. See [Boards](../boards.md) for the operation payloads.

Send a related batch with `artifacts board edit`. Read its receipt and use
the returned ids for later changes. If it lands as a suggestion, report
what is waiting for a person's decision. If the draft changed underneath
the edit, reread before attempting the placement again. Save the applied
draft with `artifacts board save <wiki/slug> --epoch N` using the draft epoch.
Confirm a version was created before marking feedback fixed.

## Refine the existing objects

Read the full board at overview zoom, then zoom in to check notes and
connectors. On a narrow screen, follow the first group through to the last
using pan and zoom. Check that no label runs out of its shape and no
connector crosses text. Make sure a branch has an obvious way back.

Tighten existing gaps, shorten long labels and reroute connectors through
free space. Reuse the original object ids while moving or resizing. Add
a shape only if it expresses a missing relationship. Leave people space
to place their own notes where a workshop or review will continue.

For an HTML cover, make the entry point and the board question easy to
find. Give linked views clear names and leave the viewer corner open.

## Viewer rules

Artifacts' forbidden patterns override the upstream guidance. Avoid coloured
bars down card edges, sparkle icons, violet for agents, tinted pill labels,
frosted glass, gradient washes and middle dots between text. Use sentence case
and plain verbs. Yellow `#ffd84d` marks a person's input. Blue `#2b8cd6`
marks an agent's change.

Leave the bottom-right 72 × 72 px clear of content and controls for the viewer's
corner button. The viewer adds no tabs: when the artifact has several pages,
link them from the pages themselves. Put big files in Nextcloud or another
sharing service and link to them with meaningful names: a link to another site
opens in a new tab. Keep the files out of the bundle.

## Pre-publish checklist

- Read the latest draft, check that groups and arrows make sense at both widths, and confirm the checkpoint before marking feedback fixed.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
