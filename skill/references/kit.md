# The kit

`artifacts init` copies the kit to `vendor/artifacts-kit/`, pinned to this CLI's version. List its files in a canvas page's `styles` and `scripts`.

**Device frames** (`frames.js`): `<a-phone>`, `<a-ipad>`, `<a-watch>`, `<a-mac>`, `<a-browser>`. Give one a `data-frame` id. `time="9:41"` sets the clock and `dark` the theme.

```html
<a-phone data-frame="welcome" data-title="Welcome">
  <main class="art-safe" style="padding-inline:20px">
    <h1 class="art-title">Welcome</h1>
  </main>
</a-phone>
```

**Tokens** (`tokens.css`): use `var(--art-accent)` and the others in `references/theme.md` in your own CSS. On a canvas, `theme` in `artifact.json` and the org's brand set them. A free-form page gets the defaults, so set your own values in its `style.css`.

**Notes:** annotate a design on the board, not in an article. Put a short note in its own frame beside the screen it's about:

```html
<section data-frame="note-pairing" data-device="none" data-title="Note: pairing">
  <p>Pairing moved here from Settings, so it's the first thing a new owner sees.</p>
</section>
```

**Primitives:** `.art-safe` keeps content clear of the status bar and home indicator. Also `.art-list`, `.art-row`, `.art-btn`, `.art-title`, and `.art-seg` (`aria-selected="true"` on the chosen part).

**Components** (`components.css`): `.art-nav` with `.art-iconbtn` and `.art-grow`, `.art-tabbar` (`aria-current` on the active tab), `.art-sheet`, `.art-toggle` (`role="switch"`, `aria-checked`), and `.art-stats`.

**Icons** (`icons.js`): `<a-icon name="search" size="24"></a-icon>`. Names: search, arrow-left, chevron-right, check, house, settings, bell, user, plus, x, heart, star, share, camera, image, message-circle, calendar, bookmark, menu, ellipsis, pencil, play, download, sliders-horizontal, map-pin. They take the text colour.

**Templates:** older starters, for canvases and Markdown articles. `artifacts init --template <name>` copies one: `design-review`, `presentation`, `case-study`, `prd`, `rfc`, `research-report` or `weekly-status`, each with a guide in `references/templates/`. Start from `--type` unless you want one of these.

**Article components** work from Markdown. A plain table wraps its words, and scrolls sideways on a phone when its columns still don't fit; inside `:::compare` it always fits:

```markdown
:::stats
- **41%** fewer steps
- **2.3×** faster
:::

:::compare
| Option one    | Option two    |
| ------------- | ------------- |
| Where it wins | Where it wins |
:::

:::steps
1. **First.** What happens.
2. **Then.** What happens next.
:::
```

**Rules that lint enforces:** seed any randomness, never draw `Date.now()`, ship every font and image in the bundle, and keep touch targets apart.
