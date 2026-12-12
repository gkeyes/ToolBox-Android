# Browser filtering

Browser menu → 广告过滤 provides a global switch, an exact-host site exception,
page element picking, per-site/all-site custom rule management, and a small
built-in resource-host blocklist. Filtering only runs in BrowserActivity's
separate browser process; TBX runtimes and their network APIs are unchanged.

## Pick and recover

Choose 选择广告位, tap the page, adjust 缩小/扩大, then 预览 and 保存.
The picker keeps its actions in a single row. Back exits picking. Saving requires a
preview of the same elements in the current document. When those elements change,
pick and preview again. Picker rules apply to the exact hostname. The saved stylesheet
also hides future matches. Exiting discards the preview and keeps saved rules.
After a save or deletion, the notice offers undo. 撤销上次操作 remains available
in the panel after timeout or manual dismissal. Undo is scoped to the current
document and the most recent edit. Navigating, starting a new selection or
changing the filter settings clears it. Undo never replaces another window’s changes. 清除此网站的点选规则 preserves manual rules.

For new picks, the selector generator checks up to five levels of structure, including
stable IDs, classes and a short allowlist of structural attributes. It tries position
only if these fail to isolate the element, with at most five additional selector
checks. Parents with more than 512 children skip the positional scan. Ambiguous
matches require a new selection. Re-pick a previously saved positional rule to
upgrade it. Existing selectors remain unchanged because the original DOM is unknown.

Rules can be added manually as either a CSS selector or a blocked request
hostname. Network host rules match that host and its subdomains, only on the
specified site. Main-frame navigations are never blocked. Refresh after network
rule changes to load previously blocked resources. Site exceptions and the
global switch disable both custom rules and the built-in baseline.

## Boundaries

- This is not an EasyList/uBlock parser. No subscriptions, regex filters,
  procedural selectors, scriptlets, or arbitrary script execution are supported.
- Element hiding does not stop downloads. The baseline only contains four
  dedicated Google advertising hosts; it does not promise comprehensive blocking.
- Only the top document is inspected. An iframe can be selected as a container;
  its cross-origin internal elements and closed shadow roots cannot be picked.
- WebView request interception does not cover every service-worker/WebSocket
  request. Video-stream-integrated ads are not removed.
- Dynamic IDs/layout changes may invalidate selectors. Positional fallback is
  labelled; all matches are previewed. Rules can be disabled or edited.
- Standard limits: 500 rules, 1024 characters per selector, up to 200 current
  matches per cosmetic selector. Root elements cannot be hidden. No polling or
  DOM observer runs during normal browsing. While the picker is active in the
  foreground, touch release requests an immediate read and a 1.8-second fallback
  detects page changes. A pending read blocks duplicate reads.
- Rule settings survive clearing browser website data and app upgrades, but
  are not yet included in tool backup/export. No browsing data leaves the device.

## Verification

`node --test scripts/tests/browser-picker.test.cjs` exercises picker state and
selector construction using a DOM test double, not a rendering engine.
`./gradlew :app:testDebugUnitTest --tests 'io.toolbox.host.browser.*'` covers
host boundaries, exemptions, switches, input validation and navigation state.
Android CI runs these on every push and pull request and compiles an optimized
release. On the default branch, it separately builds a release with the original
signing identity. The Android emulator suite runs from a manual workflow run.
Emulator checks do not establish real-device WebView or visual-layout validation.

Before broad use, check a real webpage's banner, fixed footer and iframe:
select, preview, cancel, save, reload, disable, re-enable and undo; then verify
normal scrolling, links, Back, full-screen video and a TBX page still behave.
