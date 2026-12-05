# Design

Use design for product screens and flows that need visual review.

## Put the work in device frames

Name the flow, then arrange device-framed screens in the order people encounter
them. Show one state per frame and caption it with its role. Use realistic
content, and put a short note beside a screen only when it explains a choice
the screen cannot show. Use the kit frames and match their native dimensions.

Set the page title in 36 px `--art-serif` and captions in 16 px `--art-ui`.
Use `--art-bg` for the review surface, `--art-tx` for captions and
`--art-tx2` for notes. Carry one product palette through every screen.

Arrange frames in aligned columns on desktop. At 393 px stack them in flow order
and scale each whole device to its available width. Let the page scroll. For
interactive states, make the action usable by touch and keyboard, with visible
focus and an immediate result. Check actual screen content inside the kit frames.

Anchor each screen with a lasting `data-anchor` such as `invite-expired`,
and anchor a control separately when it needs its own review.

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

- Walk the flow with realistic content, check frame bounds and captions at both widths, and test each action.
- Check stable comment anchors, file links and the clear viewer corner.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
