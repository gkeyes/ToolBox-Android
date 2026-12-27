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
