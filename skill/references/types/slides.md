# Slides

Use slides for a story someone can present or read one frame at a time.

## Set one claim per slide

Open with the result. Give each following slide one claim and one piece of evidence,
then close with the decision or request. Use the same left alignment and margins
across the deck. Give the evidence room and put presenter notes outside the slide.

Use `--art-ui` throughout. At a 960 px wide slide, use 52 px claims, 28 px
supporting text and 18 px labels. Scale the type with the slide width and cut
copy until the smallest labels can still be read on a phone. Use `--art-card`
for the slide against `--art-bg` and keep text in `--art-tx`.

Fit a 16:9 slide into the space above the controls without cropping. At 393 px,
use the available width and center the slide vertically. Keep Previous, Next
and the counter below it, reachable with Tab. Support left and right arrows
and a horizontal swipe without trapping vertical scrolling. Leave the first
and last slides visible at the ends of the deck.

Give each slide a stable `data-anchor` such as `pilot-result`. Use content ids
so reordering slides preserves comments.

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

- Read the deck in order, check slide edges and labels at phone size, and exercise arrows, swipe and the counter.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
