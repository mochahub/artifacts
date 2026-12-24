# Design

Use design for product screens and flows that need visual review.

Start with `artifacts init --type design --slug <slug>` and keep its free-form HTML page (`"kind": "prototype"`, `"device": "none"`). Do not swap it to a Markdown `"kind": "article"` page.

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

## Choose the direction before coding

Write a short brief with the audience, the task the product makes easier and
the tone it should have. Use details from the subject itself. A field notebook
might borrow the scale and markings of survey equipment. A ticketing flow
might take its typography and pace from a venue's printed programme.

Pick a direction strong enough to rule out other plausible choices. Name the
one thing someone should remember after seeing the flow. It might be a live
preview, an unexpected crop, a striking title treatment or the way a result
comes into view. Give that element the strongest placement and keep the
surrounding interface quiet.

Sketch two arrangements before committing. Name the alignment, show where
attention starts and how it moves, and decide what changes on a narrow screen.
Write down the type roles, four to six colour tokens and one compositional
rule. Try the plan against an unrelated brief. If it fits just as well, revisit
the choices using the actual content, materials and vocabulary of this product.

## Set the product typography

Use a distinctive display and reading pair, or one family with enough range
to do both jobs. A broad display serif with a compact sans can work for an
editorial tool. A single variable family can carry a utilitarian product
through changes in weight and width. Ship each font file in the bundle with
`@font-face`, because nothing loads from Google Fonts or any other host, and check
fallback metrics with long labels and real content.

Avoid Inter, Roboto, Arial and the plain system font for the product screens.
The review surface outside the devices still uses the kit typography above.
Set an explicit scale for display, headings, body and labels. Use weight, width
and spacing to make those roles clear. Keep continuous text under about
80 characters per line and give serif body copy room between lines. Use
sentence case and spare labels. Number things when they form an actual sequence.

## Give the palette a name

Choose one coherent theme and carry it through all states. Give one colour
most of the area, use quieter tones for depth, and reserve a sharp accent for
an action or focal element. Use the names and colours below as starting
points. Fonts are listed as display then body.

| Theme             | Dominant surface | Ink       | Support and accent   | Type                             |
| ----------------- | ---------------- | --------- | -------------------- | -------------------------------- |
| Ocean depths      | `#1a2332`        | `#f1faee` | `#a8dadc`, `#2d8b8b` | Barlow Condensed / DM Sans       |
| Forest canopy     | `#faf9f6`        | `#2d4a2b` | `#7d8471`, `#a4ac86` | Fraunces / Source Sans 3         |
| Arctic frost      | `#fafafa`        | `#29394d` | `#d4e4f7`, `#4a6fa5` | Archivo Narrow / Instrument Sans |
| Sunset boulevard  | `#fbf3e5`        | `#264653` | `#e9c46a`, `#e76f51` | DM Serif Text / Barlow           |
| Desert rose       | `#e8d5c4`        | `#5d2e46` | `#d4a5a5`, `#b87d6d` | Gloock / Work Sans               |
| Botanical garden  | `#f5f3ed`        | `#24392b` | `#4a7c59`, `#b7472a` | Cormorant Garamond / Mulish      |
| Modern minimalist | `#ffffff`        | `#36454f` | `#d3d3d3`, `#708090` | Archivo Black / Chivo            |

Create a named palette and type pair from the brief when the presets feel
wrong. Check contrast in the intended combinations, including icons, muted
text, disabled states and captions over photos. Reserve the viewer's
attribution colours for their roles. House rules take precedence, including
the ban on gradient washes when a reference uses a gradient mesh as a wash.

## Compose screens with a point of view

Choose a visual language for form, material, scale and rhythm before placing
elements. Carry it through both the key screen and its quieter states.

Lead with the most characteristic part of the product. Use asymmetry or a
deliberate overlap to set the focal point, and keep clear edges around type and
controls. For quiet screens, let negative space set the pace. For dense tools,
align repeated values and group related controls so density follows the task.

Give backgrounds depth with material from the subject, such as a subtle paper
grain, a cropped photograph or layered flat surfaces. Check readability against
the busiest area. Avoid the stock look of centred sections, identical rounded
cards, repeated shadows, purple gradients and a default sans on every screen.
Give each enclosure a job and use consistent radii for elements with the same role.

## Use motion and code in proportion

Save authored motion for a meaningful reveal, a transition between states or
the moment a task completes. A single coordinated entrance can set the pace.
Use action-triggered motion to show what moved or opened. Give reduced-motion
users the same information immediately. Keep layout and controls stable during
loading and make focus visible throughout the flow.

Use plain layout and CSS for a static review. Add state and orchestration
when the design depends on an interaction or a coordinated sequence. Keep
style selectors scoped to their component roles and check spacing after
combining them. Preview real, empty, long and error states inside the device.
Use the same action words in controls and results. Give empty states a next
step and give errors a concrete recovery action.

Review the rendered screens at both widths. Look for an obvious first read,
an intact focal point and a clear next action. Remove explanations and visual
effects that compete with the work.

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

- Walk the flow with realistic content, check frame bounds and captions at both widths, and test each action.
- Check stable comment anchors and file links.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
