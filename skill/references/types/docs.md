# Docs

Use docs for decisions, plans and updates that someone needs to read and act on.

## Use one reading column

Open with a serif title and a short lead that states the outcome or the decision needed.
Follow with context, evidence and the decision. End with named owners and dates for
any outstanding work. For an update, report what changed since the last one.
Ask someone unfamiliar with the work to read the draft and say what they would do next.

Use `--art-serif` for the 36–56 px title and `--art-ui` for 22 px section headings,
17 px body copy at 1.6 line height and 14 px notes. Set text in `--art-tx` on
`--art-card`. Use `--art-tx2` for dates and captions and underline links.

Set the column to about 68 characters on desktop. At 393 px use 20 px side
padding, keep the body size and let headings wrap. Keep wide tables inside
their own scroll region. Use normal page scrolling and linked section headings
for long docs. Leave source links visible and give keyboard focus a clear outline.

Give each reviewable section a stable `data-anchor` such as `decision` or
`rollout-risk`. Keep that id when you revise its heading or move the section.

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

- Check that the opening makes sense without a meeting, and that sources, owners and dates support the decision.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
