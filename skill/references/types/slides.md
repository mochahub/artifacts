# Slides

Use slides for a story someone can present or read one frame at a time.

Start with `artifacts init --type slides --slug <slug>` and keep its free-form HTML page (`"kind": "prototype"`, `"device": "none"`). Do not swap it to a Markdown `"kind": "article"` page.

## Set one claim per slide

Open with the result. Give each following slide one claim and one piece of evidence,
then close with the decision or request. Use the same left alignment and margins
across the deck. Give the evidence room and put presenter notes outside the slide.

Use `--art-ui` for viewer controls and as the starter slide face. At a
960 px wide slide, use 52 px claims, 28 px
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

## Build the story for its setting

Decide whether the deck is a live talk or a pre-read. A live talk can let
the speaker explain the chart and carry detail in notes. A pre-read needs
standalone claims, enough evidence to interpret the visuals and visible
sources. Set the length to the audience's time and the decision they need.

Write the slide claims as an outline. The opening should state what matters.
Add a short overview or section dividers when the deck has several topics.
Read the claims alone to check whether they follow from each other and lead
to a clear conclusion. End with an action, decision or discussion prompt.

## Choose a palette and type treatment

Choose colours that suit the subject and the audience. A coastal field
report might take its ink and accent from a marine chart. An energy audit
might use graphite, white and a sharp orange for the readings that need
attention. Give one colour most of the visual weight, use one or two
supporting tones and reserve a strong accent for emphasis.

Keep the review surface in the kit colours above. For a custom deck, pick
a distinctive display face and a contrasting, legible body face. For
example, use Barlow Condensed for claims and Source Sans 3 for evidence.
A single expressive family can also work when weight and width distinguish
the roles. The sizes above are the starting scale for a 960 px slide.
Check text with the fonts that will actually render and give fallback
fonts enough room. Make both text and icons legible over their backgrounds.

Choose one motif tied to the topic, such as the crop used for field photos
or the way a reading is annotated on a diagram. Carry it across relevant
slides. Keep the same title position for slides of the same kind and use
a distinct title treatment for the opener or a section break. Use whitespace
or a solid background change to mark a transition. Avoid accent underlines
and bars along slide edges.

## Give each claim a composition

Select the layout that makes the evidence easiest to understand. Keep the
deck's margins, title alignment and spacing consistent while allowing
individual slides to use different shapes.

| Layout          | Use it for                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Two columns     | Pair a claim or explanation with a chart, drawing or supporting facts. Align the starts and give the evidence enough width.   |
| Image with text | Show a tangible subject, environment or change. Crop around what matters and keep the caption or claim on a readable surface. |
| Big number      | Put one decisive measurement first. Keep its unit, period and comparison close to the figure.                                 |
| Timeline        | Show order or elapsed time. Use dates for milestones and arrows where the direction needs to be explicit.                     |
| Comparison      | Put options or before and after views side by side. Use matching labels and scales for comparable measures.                   |
| Quote           | Give a short, telling line the full slide. Add the speaker and context near it. Typography can carry the visual here.         |

Vary layouts as the story moves. Use the same comparison layout when the
reader needs to compare several slides as a set. Replace routine
title-plus-bullets slides with visual evidence, a small table or a diagram
when the content supports one. Left-align paragraphs and keep presenter
detail in notes. Allow room around each slide's strongest element.

## Check the rendered deck

Open every rendered slide. Look first for clipped text, overlapping
elements and labels or citations close to an edge. Give a crowded claim
more width, shorten the copy or split the slide. Keep a figure with its
unit and give titles room to wrap without colliding with the evidence.

Check the thumbnail sequence for pacing and the full slides for alignment.
Compare title positions, inter-column gaps and chart label sizes across
slides of the same kind. Check that photos retain their subject, axes and
icons have enough contrast, and template placeholders are gone. Re-render
after fixing a slide and check both neighbouring slides for consistency.

At phone width, navigate the deck and read the smallest essential text.
Check that cropped images, controls and the viewer corner stay clear.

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

- Read the deck in order, check slide edges and labels at phone size, and exercise arrows, swipe and the counter.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
