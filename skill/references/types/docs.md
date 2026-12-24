# Docs

Use docs for decisions, plans, audits, case studies and updates that someone needs to read and act on.

**Build as a free-form HTML page.** Start with `artifacts init --type docs --slug <slug>` and edit its `index.html` and `style.css` (`"kind": "prototype"`, `"device": "none"`). **Do not replace `index.html` with a Markdown `"kind": "article"` page.** Free-form HTML pages fill the desktop window cleanly, support pinned comments on every `data-anchor`, and let wide tables, before/after comparisons and screenshots use desktop space properly.

## Keep prose readable and let rich content use desktop width

Open with a serif title and a short lead that states the outcome or the decision needed.
Follow with context, evidence and the decision. End with named owners and dates for
any outstanding work. For an update, report what changed since the last one.
Ask someone unfamiliar with the work to read the draft and say what they would do next.

Use `--art-serif` for the 36–56 px title and `--art-ui` for 22 px section headings,
17 px body copy at 1.6 line height and 14 px notes. Set text in `--art-tx` on
`--art-card`. Use `--art-tx2` for dates and captions and underline links.

Keep running prose to a comfortable reading measure (about 68–74 characters, which
the starter sets) on desktop, **but let wide tables, before/after comparisons, screenshot galleries,
charts and multi-column grids expand to a wide desktop container (1040–1200 px)**
with wrapped cell text (`white-space: normal`) so nothing is clipped mid-word or
trapped behind a narrow horizontal scrollbar. In the starter, `.table-scroll`, `table`,
`figure` and `.wide` take the full width. For long reports and audits, add a
clean section jump bar or desktop side table of contents so reviewers can move
straight to any section. At 393 px use 20 px side padding, stack grids into one
column, keep the body size, let headings wrap, and scroll only genuinely wide
data tables horizontally inside their own container. Leave source links visible
and give keyboard focus a clear outline.

Give each reviewable section, table, finding group or figure a stable `data-anchor`
such as `decision`, `rollout-risk` or `w-002`. Keep that id when you revise its
heading or move the section.

## Draft from the reader's question

Before writing, settle who reads this, what they already know, and the decision or action
they should reach. Read the current draft, linked decisions and notes before asking for
anything. Ask only about gaps that would change the document: who decides, what was ruled
out and why, and what happens if the decision slips.

Start with the least settled section, and write the lead last so it promises what the body
delivers. Lead each section with its answer and put the evidence next to the claim, with a
source the reader can open. Keep confirmed decisions apart from proposals and open
questions. Use a table when the same attributes are compared across options. Describe any
image that carries evidence in alt text.

Then reread only the draft, as someone new to the project. List what they would ask: who
owns the next step, when, what a term means, where a claim came from. Fix each one the text
doesn't answer, and cut background that is said twice. When revising, keep the sections
already agreed and their comment anchors.

## Match the internal communication to the audience

Use the team's established format where one exists. Gather recent facts
from the people and records responsible for the work. Write the most
important information first and keep links beside the claims they support.

| Format          | Structure                                                                                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3P update       | Name the team and dates. **Progress** covers recent outcomes and metrics. **Plans** names the next priorities. **Problems** names blockers, impacts and any help needed. Use one to three sentences per section. |
| Newsletter      | Open with the items that affect the most people. Group short entries by company announcements, major milestones and leadership updates. Link to the original announcements and use the company's voice.          |
| FAQ             | Use one real reader question per heading. Give the answer in one or two sentences, link the authoritative source and identify who can confirm any open point. Prioritize questions people ask repeatedly.        |
| Incident report | Lead with status, who was affected and for how long. Give a dated timeline, then cover the cause or current evidence, mitigation, recovery and follow-up actions with owners and dates.                          |

Keep a 3P update readable in under a minute. Match detail to scope, with
company outcomes for a company update and concrete work for a team update.
For a newsletter, include entries that change what employees know or do.
For an incident, use a single time zone and distinguish a confirmed cause
from a working hypothesis. Give the reader a clear place to get updates.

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

- Check that the opening makes sense without a meeting, and that sources, owners and dates support the decision.
- Check stable comment anchors and file links.
- Check the page at 393 px and desktop width, then run `artifacts lint` and
  `artifacts render`.
