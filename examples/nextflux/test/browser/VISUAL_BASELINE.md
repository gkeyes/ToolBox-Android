# NextFlux visual baseline (UI audit P0-A)

Static screenshots of the current NextFlux UI, taken **before** any visual
refactor. The spec boots the real production app (the Vite dev entry on
`http://127.0.0.1:4176/`), mounts real components and only replaces the native
account/storage/network boundary. It does not change product CSS or JSX.

## What is captured

Every screen is captured at:

| Window class | Size | Sidebar (on content screens) |
|---|---|---|
| compact | 390 × 844 | mobile drawer, closed |
| medium | 700 × 900 | mobile drawer, closed |
| expanded | 1300 × 900 | persistent sidebar, folded with `Ctrl+B` (split list/reader layout) |

…in both the default **light** and default **dark** themes
(`page.emulateMedia({ colorScheme })`, `data-theme="light"|"dark"`).

The full matrix is **17 screens × 3 window classes × 2 themes = 102 PNGs**.
Snapshots live next to the spec in `visual.spec.js-snapshots/` and are named
`<screen>-<compact|medium|expanded>-<light|dark>-linux.png`.

| Snapshot prefix | Screen / state | Test |
|---|---|---|
| `login` | Login page, token form, no account | `login` |
| `today-cards` | Today, unread tab, card list style (`data-list-style="cards"`) | `today-cards` |
| `today-lines` | Today, unread tab, grouped-line list style (`data-list-style="lines"`) | `today-lines` |
| `category` | Category `城市与生活` list, filter `all`, read + unread rows | `category` |
| `reading` | Real reader (`ArticleView`) open on article 9101: inline image, video card, long link, touch dock; split category list at ≥600px | `reading` |
| `sheet` | Reader "更多" bottom sheet (real `MobileSheet`) over the reading screen | `sheet` |
| `settings-general` | Settings › 常规 | `settings` |
| `settings-appearance` | Settings › 外观 | `settings` |
| `settings-readability` | Settings › 阅读 | `settings` |
| `settings-ai` | Settings › AI | `settings` |
| `settings-backlog` | Settings › 实验性功能 | `settings` |
| `settings-speech` | Settings › 语音朗读 | `settings` |
| `settings-shortcuts` | Settings › 快捷键 | `settings` |
| `settings-about` | Settings › 关于 | `settings` |
| `sidebar` | Today list with the sidebar open (drawer at 390/700, persistent sidebar at 1300) | `sidebar` |
| `board` | 今日看板 after a deterministic generated report (4 topics, 11 sources) | `board` |
| `article-menu` | Article card context menu after long-press / context-menu on the Today card list | `article context menu` |

There are 10 Playwright tests (one per screen family; `settings` captures eight
tabs). Each test captures its six window/theme combinations.

## Exact run command

From `examples/nextflux` (or `npm run test:visual`):

```sh
NEXTFLUX_VISUAL=1 TZ=UTC \
NEXTFLUX_CHROMIUM=/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell \
npm --prefix test/browser run test:visual
```

From `examples/nextflux/test/browser` (use the worktree path when working in a
worktree):

```sh
NEXTFLUX_VISUAL=1 TZ=UTC \
NEXTFLUX_CHROMIUM=/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell \
npx playwright test visual.spec.js
```

Regenerate baselines after an intentional visual change:

```sh
NEXTFLUX_VISUAL=1 TZ=UTC \
NEXTFLUX_CHROMIUM=/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell \
npx playwright test visual.spec.js --update-snapshots
```

`NEXTFLUX_CHROMIUM` is only needed for this ARM Linux container; CI uses
Playwright's installed Chromium. A full visual run takes about 2.3 minutes with
the config's default one local worker (four CI workers); the 10 tests are
isolated and can run in parallel. Do not run two Playwright commands at the same
time in this checkout (they share ports 4175–4177).

`visual.spec.js` stays in `testMatch` so it is discovered with the rest of the
suite, but it skips itself unless `NEXTFLUX_VISUAL=1` is set. The GitHub
runner image installs no CJK font (only `fonts-noto-color-emoji`), so the same
page renders different glyphs there; these PNGs are a design-review gate for a
machine with Noto Sans CJK (this container has it), not a CI gate. The
non-visual browser suite still runs in CI.

## Determinism

- External requests are blocked by the existing
  `fixtures/startup-native.js` boundary (only the local origin answers).
- `fixtures/visual.js` boots the app with a fixed account, fixed clock
  (`2026-06-13T16:48:00+08:00`), `Asia/Shanghai` timezone and `zh-CN` locale.
- Seeded data is fixed: category 7, 6 feeds with SVG data-URI icons, 13 articles
  (11 unread, 2 read, 1 starred) with fixed IDs/titles/times. Article content
  images are deterministic canvas PNG data URLs (shapes only, no text/fonts);
  no image is fetched.
- `ToolBox.network` is stubbed: `PUT /v1/entries` returns 204 locally (marking
  an article read never reaches Miniflux); everything else behaves like the
  existing offline boundary.
- The app's own settings are close to the shipped defaults: `syncInterval: "0"`
  (no background sync can race a capture), `fontSize: 16`, `cardImageSize:
  "small"` so the card thumbnails are visible, default reading typography.
  The AI/speech keys come from the fixture; no provider is contacted.
- Screenshot options: `animations: "disabled"`, `caret: "hide"`,
  `maxDiffPixels: 24`, `threshold: 0.2`. The threshold only absorbs browser
  anti-aliasing; it is deliberately not raised to mask layout/colour changes.
- Before each capture the spec awaits `document.fonts.ready`, two animation
  frames and a short settle. Menu/drawer rows are awaited until their bounding
  box stops moving before clicking, so a capture never lands mid-transition.

## Fixture choices and simplifications

- **Reading** uses the production `ArticleView` with seeded local data instead
  of `fixtures/article-navigation.jsx`. The navigation fixture replaces the
  reader toolbar with a constant-height stub and has no image/video content;
  the audit needs the real reader chrome (touch dock, actions, typography) and
  media wrapping. Article 9101 is seeded as already read, so opening it does
  not mutate the list behind it. Its content includes a 240×135 inline PNG,
  a `<video>` card with a local poster and a fake `https://media.example.invalid`
  source (never clicked), and a long unbroken `https://example.invalid` link.
- **Sheet** is the real reader "这篇文章" bottom sheet opened from the reader's
  "更多" button. It exists at all three widths because the context has
  `hasTouch: true` and the CSS uses the coarse-pointer reader dock.
- **Settings** is opened through `settingsModalOpen` on every tab. With touch
  input (`(pointer: coarse)`) the real settings shell renders its `MobileSheet`
  at all widths: compact/medium show the menu → tab navigation with the back
  button, expanded shows the rail + content inside the same sheet. The
  pointer-fine desktop modal variant is therefore not captured.
- **Board** is the real board page after a deterministic fake AI run: the
  fixture replaces `ToolBox.network.openStream/readStream` with canned JSON
  for four topics. `aiContextWindow: "1000000"` keeps it to one article batch;
  `autoBoardEnabled` stays at its default. The full written report/digest is
  not generated (it stays collapsed).
- **Article context menu** is invoked with a right click on the card, which
  fires the same `onContextMenu` handler as Android's native long-press. The
  Playwright touchscreen API has no timed hold, so a real 600ms touch gesture
  and its native event sequence are not exercised here.
- **Sidebar** is opened explicitly. On the content screens at 1300px the
  persistent sidebar starts open in the app and is collapsed so the split
  list/reader layout is the subject; the `sidebar` screen opens it again.
- Feed/category icons are tiny deterministic SVG data URIs; article covers are
  derived from the seeded content images by the production metadata code.
  None of the fixture data is random or time-of-day dependent.

## Not covered by this baseline

- Pointer-fine desktop chrome (hover states, topbar reader layout, settings
  modal, keyboard focus rings).
- Other colour themes (`stone`, `leaf`, `nord-dark`) and non-default accent
  colours. Light/dark only, as requested.
- Large text / 1.3× font scale, landscape, other locales, reduced-motion and
  reduced-transparency variants, RTL.
- Empty, loading, error, offline, AI-summary, search, alert and history-board
  states; scrolling positions; every Board view mode.
- All-articles/starred Today tabs, feed lists (`#/feed/:id`) and the root home
  list as separate snapshots.
- A true touch long-press and the native Android WebView contextmenu sequence.

The baseline is Chromium/Linux-specific (`-linux.png` suffix). Generating on
another platform creates a separate set of files.

## P2 change log

P2 converges one component into `src/design/components/<name>.css` at a time
and regenerates the baseline after each component, so every changed snapshot
has a spec-backed reason.

### switch (3.10)

- Track: 64×28, off `--ds-switch-off` (`rgb(120 120 128 / .36)` in dark),
  on `var(--success)` (`#34C759` / `#30D158`) instead of the accent colour.
- Knob: 40×24, radius full, white; travel `64 − 40 − 4 = 20px`.
- Hit area: 64×48 via the root switch row/control; standalone press scales
  the knob (`--ds-press-scale`), the old glass/brighten/grow press is gone.
- New snapshots: `settings-appearance`, `settings-general`,
  `settings-readability`, `settings-speech` (all viewports/themes with
  switches) and `sidebar` (background-sync and hidden-feeds switches). The
  other settings tabs have no switch and are unchanged.

The `article-menu` spec now resets the list scroll to the top before opening
the context menu: the lifted card copy follows the list scroll, so the
baseline had been nondeterministic across viewport switches. No visual change
is intended by that fix.

## P2–P4 change log (NextFlux 1.61.0)

The remaining component convergence (P2), page layout (P3) and press/contrast
polish (P4) changed the baseline in the following spec-backed ways. All 102
PNGs were regenerated with `visual.spec.js --update-snapshots`; 10 tests pass.

### Tokens and foundations

- `--ds-topbar` 56, `--ds-row-min` 52, `--ds-text-headline` 17; new tone
  purple/pink/cyan tokens and `--ds-shadow-indicator`.
- Secondary text alpha raised from 62% to 75% so stone/leaf secondary text
  reaches 4.5:1 on its own surface (`startup` palette test enforces it).
- Type, spacing, radii, glass, shadow, motion and z-index now live in
  `src/design/tokens.css`; lens targets cover only chrome, never filled buttons.

### Components

- **Icon buttons**: 48px hit target, 44px painted disc, 20px/1.75 icons,
  press scales the disc only, selected changes only the icon colour.
- **Text / inline buttons**: primary and danger are flat 50px / 17px 600;
  tonal is 48px / 15px 600; inline text `.nf-action` is a 40px painted face
  inside a 48px hit, keeps tonal accent/neutral/danger faces so adjacent
  Today commands stay distinct, scales only on press.
- **Switch**: 64×28 track, 28px travel knob, green on state, 64×48 hit area.
- **Chips / segmented / topbar**: board chips are 32px pills inside a 48px hit;
  segmented is 48px tall with a 40px indicator and density-aware inline steps;
  topbar is a transparent sticky 56px bar with a 48px actions capsule.
- **Lists**: 52px rows, 17px/600 titles, hairline separators, meta grid; read
  state changes only the title colour, selected only adds the 3px accent inset
  bar, pressed uses a state layer without scaling; list style defaults to
  `auto` and resolves by window class (compact cards, medium/expanded lines).
- **Reader**: top bar aligned to the article column, close button hidden in
  expanded split, 560px reading column rhythm; the dock has five items (share
  moved to the secondary group / More sheet), labels via `::after`, one glass
  layer; speech bar and dock clearance keep the last line visible.
- **Sheets / menus / settings**: menu glass on sheets and toasts, 34px radius,
  grouped rows 48px, footer buttons equal 50px height; settings switches to a
  rail at medium (≥600px) instead of a compact `< 768px` JS breakpoint.
- **Press / focus**: pressed controls scale only (no grow/brightness), blue
  focus ring appears only for keyboard focus (touch suppressed), and reduced
  transparency / reduced motion / performance mode fall back to solid chrome.

### P3 layout and browser tests

- Narrow split-pane list headers wrap the filter capsule onto its own row
  below the title and actions instead of clipping labels; when even that is
  too narrow the capsule scrolls horizontally with the selected tab kept in
  view. P2/P3 tests that asserted the old 40px actions or all labels on one
  line were updated to the new 48px targets, window-class list style, wrapped
  filter row, hidden expanded close button, and read/unread equal-surface rule.
- `sheet footers`, `alert footer`, `icon button`, `topbar`, `gallery` and
  packaged reader tests now check the new 48px targets, ::before close disc,
  equal footer buttons, speech clearance, and expanded-pane navigation.

## 1.62.0 change log — iOS row flash and legacy CSS cleanup batch

- **No accent bars.** Selected/active article rows no longer draw the inline-start
  3px accent bar or legacy active tint. A tap lights the whole row with
  `--ds-row-flash`; selecting an article plays a one-shot full-row flash and
  settles back to `--ds-card`. The focus/hover/selected dimensions remain
  separate. The equivalent accent strips in Today child cards, sidebar
  notifications, article/summary blockquotes and board digest quotes are
  removed (blockquotes use a tonal card instead).
- **Legacy cleanup batch.** Removed superseded component rules from legacy
  stylesheets (iOS 27, reader, views, inline-actions, lens-host, panel-glass,
  performance, index, compact-controls, settings, board, title-filter):
  more than 1.4k lines and the design-audit `duplicateClasses` ledger dropped from
  193 to 150 (literal entries 421 → 355). The remaining ledger entries are
  cross-component references and base/vendor shared classes that still need
  their owning component files; the legacy layer is no longer the source of
  list/tab/action geometry.
- Split-pane list widths and narrow-header container rules moved from
  `reader.css` into `topbar.css`; article/summary/card/source/theme typography
  now comes from the component files. The visual diff in the reading/settings
  snapshots is the intended migration: list titles use the 17/600 sans topbar
  title, compact rows use 15/600 sans titles, and filter tabs use the 13/600
  sans stack with count-below labels.

## 1.62.1 change log — remove blank header space and compact reading/settings chrome

- **No empty list caption row.** The sync-status row now renders only while it
  has text; an idle list no longer reserves a 24px blank band (dark mode showed
  it as a black placeholder) between the top bar and the first card. The status
  row still appears above the list during sync and updates `--list-header-h`.
- **Compact reader shares one line.** On phones/touch layouts the floating
  close disc and the feed pill occupy the article's first line; the article
  starts immediately below the top bar instead of after a dedicated close row.
  The feed offset applies only where the close disc exists, so expanded reading
  aligns the feed, title and body on the same inset.
- **Sidebar footer rows compacted** (background sync, feed notifications,
  account) and the **settings rail** now uses the same secondary surface as the
  sheet in dark mode; the duplicate medium-sheet "设置" heading is removed and
  the sheet shows a single drag handle.
- **Top bar/segmented styles are direct ds-components rules** (their nested
  `@layer ds-components` wrappers were removed), so the action capsule paints
  one glass surface and icon slots no longer draw nested discs.
- **Today group read action no longer overlaps the count.** The action sits
  in its own auto-sized grid column: narrow groups show the icon only, wide
  groups show the text pill without covering the meta row. Expanding a group
  rotates its chevron and unfolds member rows instead of snapping.
- **Motion pass (Stringers motion track reference).** Kept the iOS-style reader
  push/swipe transitions and added: settings column pane slide + rail selection
  transition, split-reader article crossfade, Today group member/chevron
  animation, list filter crossfade, and route/list/board entry fades. All new
  motion is compositor-only (opacity/transform), uses the ds duration/easing
  tokens, and is disabled for reduced-motion settings/hosts.

## 1.62.2 — board view transition and CI timeout

- The board editorial/brief/timeline presentation switches animate with the same
  short opacity/slide settle as the other view changes.
- `article-navigation.spec.js` gets a 60s file timeout so CI's cold fixture boot
  can use the existing 40s title wait without hitting Playwright's 30s default.

## 1.63.0 — global motion and stable sync status

- Sync status now floats under the list bar and is rendered only with text; it
  no longer changes header height or list scroll inset (the 10s CI viewport
  restore test was seeing a timing-sensitive shift).
- Global motion coverage: reader push/swipe, split-reader fade, settings compact
  slide + medium pane slide + rail transition, filter content fade, Today group
  chevron/member unfold, board view change, list/board route entry, plus the
  existing menu/sheet/dialog/toast/tab-indicator/button-press motion. JS view
  fades now derive duration/easing from `src/design/spring.mjs`.
- Bumped to 1.63.0 (versionCode 269).

## 1.63.1 — CI fixture timeout margin

- `article-navigation` waits 90s for the large fixture title and each test has a
  180s budget; CI workers had intermittently exceeded the previous 40s wait.

## 1.63.2 — baseline refresh and compact board header

- Refreshed the About version label and board baseline. The board header now
  puts the scope tabs (今日报告 / 历史报告) beside the title on wide screens instead of
  centring them in a separate empty row; narrow screens keep a left-aligned
  second row. This removes the large blank band above the board summary.

## 1.63.3 — Today read action is icon-only

- The Today group read action is always the 48px icon button: the text pill
  no longer consumes a full grid column and the card title keeps the full width.
  Only the meta row reserves its right inset, so counts never sit under the icon.

## 1.63.4 — measured reader header gutters

- Reader close disc ↔ feed pill: 48px hit box + 8px gutter (10px visible from
  the inset disc); feed pill icon ↔ name and name ↔ chevron are 8px.
- The packaged reader test and Today group test now assert minimum visible
  gutters instead of only asserting "no overlap"; refreshed reading snapshots.

## 1.63.5 — close disc shadow

- Chrome icon discs (close, toolbar) use a 2 px offset / 8 px shadow in light and
  2 px / 10 px in dark instead of the 6 px / 18 px capsule shadow; the larger
  blur bled under the neighbouring feed pill and looked like a grey halo.
- Refreshed the screen baselines that contain floating chrome discs.
