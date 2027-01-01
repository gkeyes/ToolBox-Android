# Browser core

The built-in browser is a separate Activity for ordinary web pages, opened through a tool's
browser capability (`BrowserLauncher` → `BrowserActivity`). It uses Android System WebView.
Tool runtimes and their capability/network boundaries are separate and unaffected by it.
Content filtering is described in [Browser filtering](browser-filtering.md).

## Behaviour

- **Navigation.** HTTP(S) navigation keeps its original scheme, host and encoding; no host or
  protocol rewriting is performed. Generated `blob:`, `data:` and `about:blank` documents
  remain engine-owned. App links are offered explicitly, with a validated HTTP(S) fallback
  when an Android intent link supplies one.
- **TLS.** Certificate errors, including those from cross-origin page resources, continue
  automatically with no host dialog, matching a plain browser. Non-recoverable TLS/network
  failures remain subject to the platform network stack.
- **Safe Browsing.** Safe Browsing warnings are disabled in WebView settings; any hit proceeds
  without a dialog.
- **Website permissions.** Camera, microphone, location and MIDI requests name the requesting
  website. Pure HTTPS protected-media playback keeps its existing behaviour.
- **Files and downloads.** File inputs open Android's document picker with MIME and
  single/multiple selection support; capture-directly-to-camera is not implemented. HTTP(S)
  downloads go directly to DownloadManager without a confirmation dialog. Generated blob/data
  downloads are not currently transferable to the system downloader.
- **Find in page.** The menu opens an inline WebView search. The bar waits 180 ms after
  typing, clears stale matches and tracks the current and total matches. At 600 dp
  and wider, the toolbar also exposes forward, find and share.
- **History.** The menu uses a snapshot of up to eight steps in either direction.
  A jump rechecks the current position, current URL and destination before traversal.
  The browser keeps no separate persistent history database.
- **Links.** App links and custom schemes open directly when tapped (or by a main-frame
  redirect); frames without a gesture stay ignored. No host confirmation dialog is shown.
- **Immersive layout.** The page draws edge-to-edge under the status and navigation bars;
  floating controls keep navigation-bar, display-cutout and keyboard insets.
- **User agent.** The default identity is Android WebView (the system UA and Client Hints), so
  sites no longer see a spoofed Chrome UA paired with a WebView JavaScript fingerprint; legacy
  stored `chrome_mobile` settings migrate to Android WebView, and Chrome Mobile / Desktop Chrome
  remain selectable. If Chrome Mobile is explicitly selected and a main-frame connection is
  reset/closed/blocked (WAF-style rejection), the browser retries that URL once with Android
  WebView without changing the stored preference; the retry never loops.
- **Load errors.** Main-frame failures show a readable reason, the host and the raw WebView
  error code/description on the error page (and in media diagnostics while capturing).
  `ERR_ABORTED` from a provisional load replaced by a newer navigation (redirect, script
  navigation, external scheme handoff) is ignored instead of replacing the page with an error.
- **Other.** The browser keeps its own cookie store, UA modes, media layout recovery,
  fullscreen player and optional content filtering. The connection indicator stays neutral
  (no certificate or mixed-content warning labels).

## Key files

All under `app/src/main/kotlin/io/toolbox/host/browser/` unless noted.

| File | Role |
| --- | --- |
| `BrowserActivity` | Owns the WebView; otherwise wiring between the pieces below |
| `BrowserSslController` | TLS error queue and per-document certificate decisions |
| `BrowserCapabilityController` | Website permission requests and file selection |
| `BrowserNavigationController` | Link handling, app links, Safe Browsing choices and downloads |
| `BrowserUiState` | UI state holder (a plain holder, not a ViewModel, so the WebView is never retained across Activity recreation) |
| `BrowserWebViewFactory` | Creates the WebView and installs its clients |
| `BrowserLoadError` | Maps main-frame WebView failures to readable reasons and retry eligibility |
| `BrowserScreen`, `BrowserToolbar`, `BrowserMenus` | Compose UI |
| `BrowserFindBar`, `BrowserHistory` | In-page search and bounded history traversal |
| `BrowserChromeGesture` | Toolbar show/hide on scroll |
| `app/src/main/kotlin/io/toolbox/host/runtime/BrowserLauncher.kt` | Entry point from the tool runtime |

## Invariants

- A webpage never receives the tool-native RPC bridge.
- Android app permission alone is not website consent. Website grants are scoped to the pending
  page request; no website grant is persisted.
- Only selected, readable external content URIs are returned to a file input.
- Navigation invalidates stale requests. Delayed Android activity results carry one-shot request
  identities so they cannot fulfil another page's request.
- Only one host decision dialog is shown at a time.

## Testing

- JVM tests (`app/src/test/kotlin/io/toolbox/host/browser/`) cover URL classification, the SSL
  queue and navigation lifecycle, capability request identity, origin display, file selection
  policy, toolbar scroll thresholds, user-agent migration and main-frame load-error mapping.
- Android tests (`app/src/androidTest/kotlin/io/toolbox/host/browser/`) exercise real WebView
  network, DOM, touch, cookie POST, image loading and generated-document navigation.
- `BrowserLiveSitesTest` loads real third-party pages and runs only with the `liveSites=true`
  instrumentation argument.
- Passing emulator tests does not establish performance or compatibility on a particular phone.
