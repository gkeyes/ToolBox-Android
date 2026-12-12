package io.toolbox.host.browser

import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Only native-initiated evaluateJavascript callbacks cross the boundary. Pages get no native API.
 * [scope] runs on the main thread; stored rules and the picker script are read on Dispatchers.IO. */
class BrowserFilterController(context: Context, private val scope: CoroutineScope) {
    private val store = BrowserFilterStore(context)
    private val script = scope.async(Dispatchers.IO, start = CoroutineStart.LAZY) {
        context.applicationContext.assets.open("browser/element-picker.js").bufferedReader().use { it.readText() }
    }
    var snapshot by mutableStateOf(BrowserFilterSnapshot())
        private set
    private val engine = BrowserFilterEngine()
    private data class RequestPage(val host: String, val blocked: AtomicInteger = AtomicInteger())
    @Volatile private var requestPage = RequestPage("")
    @Volatile private var page: WebView? = null
    private var generation = 0
    private var pickerEpoch = 0
    private var pickerRequested = false
    private var pollPending = false
    // Null means no engine. An empty list can still be a running inspector.
    private var installedSelectors: List<String>? = null
    var saving by mutableStateOf(false)
        private set
    private var key = newKey()
    var site by mutableStateOf("")
        private set
    var picker by mutableStateOf(PickerState())
        private set
    var sheet by mutableStateOf(false)
    // Identity is intentional: showing the same success text again restarts its timeout.
    class Notice(val message: String, val autoDismiss: Boolean = true)

    var notice by mutableStateOf<Notice?>(null)
        private set
    private data class RuleEdit(val before: List<BrowserFilterRule>, val after: List<BrowserFilterRule>)
    private var undo by mutableStateOf<RuleEdit?>(null)
    val canUndo get() = undo != null
    /** Requests blocked on the current page, mirrored from the network-thread counter at most every [CountPublishMs]. */
    var blockedCount by mutableIntStateOf(0)
        private set
    private val countPublishPending = AtomicBoolean(false)

    data class PickerState(
        val active: Boolean = false, val selector: String = "", val count: Int = 0,
        val warning: String = "", val preview: Boolean = false,
        val canShrink: Boolean = false, val canExpand: Boolean = false,
    )

    fun attach(view: WebView, url: String) {
        page = view
        navigated(url)
    }

    fun navigated(url: String) {
        if (pickerRequested) page?.evaluateJavascript("window[${JSONObject.quote(key)}]?.stop()", null)
        generation++
        pickerEpoch++
        pickerRequested = false
        pollPending = false
        key = newKey()
        installedSelectors = null
        site = BrowserFilterValidation.urlHost(url).orEmpty()
        requestPage = RequestPage(site)
        blockedCount = 0
        picker = PickerState()
        sheet = false
        clearFeedback()
    }

    fun historyChanged(url: String) {
        val host = BrowserFilterValidation.urlHost(url).orEmpty()
        if (host != site) navigated(url)
    }

    fun detach(view: WebView) {
        if (page !== view) return
        // The renderer may already be gone; do not evaluate script while disposing it.
        pickerEpoch++
        pickerRequested = false
        pollPending = false
        picker = PickerState()
        installedSelectors = null
        page = null
        clearFeedback()
        generation++
        requestPage = RequestPage("")
        blockedCount = 0
    }

    init { refresh() }

    /** Re-reads stored rules off the main thread; a local [change] made meanwhile wins over the read. */
    fun refresh() {
        val token = engine.revision()
        scope.launch {
            try {
                val (revision, read) = withContext(Dispatchers.IO) {
                    val stored = runCatching { store.read() }.getOrNull()
                    engine.offer(token, stored) to stored
                }
                if (read == null || revision == null || !engine.isCurrent(revision)) return@launch
                snapshot = read
                if (pickerRequested && !read.active(site)) stopPicker()
                applyToPage()
            } finally {
                engine.release()
            }
        }
    }

    fun change(transform: (BrowserFilterSnapshot) -> BrowserFilterSnapshot) {
        val previous = store.read()
        val updated = transform(previous)
        if (updated != previous) clearFeedback()
        if (updated.rules != previous.rules) {
            undo = RuleEdit(previous.rules, updated.rules)
            notice = Notice("规则已更新")
        }
        if (updated != previous) store.write(updated)
        publish(updated)
    }

    private fun publish(updated: BrowserFilterSnapshot) {
        snapshot = updated
        engine.replace(updated)
        stopPicker()
        applyToPage()
    }

    fun intercept(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (page !== view || request.isForMainFrame) return null
        val current = requestPage
        // Runs on a WebView network thread; the first page waits for stored rules instead of skipping them.
        val rules = engine.awaitLoaded()
        if (!rules.blocks(current.host, request.url.toString(), mainFrame = false)) return null
        current.blocked.incrementAndGet()
        if (countPublishPending.compareAndSet(false, true)) {
            scope.launch {
                delay(CountPublishMs)
                // Clear first: a request counted after this point schedules the next publish.
                countPublishPending.set(false)
                blockedCount = requestPage.blocked.get()
            }
        }
        return WebResourceResponse("text/plain", "UTF-8", 200, "OK", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
    }

    fun applyToPage(forceInstall: Boolean = false, after: ((Boolean) -> Unit)? = null) {
        val view = page ?: run { after?.invoke(false); return }
        val expected = generation
        val host = site
        if (host.isEmpty() || BrowserFilterValidation.urlHost(view.url.orEmpty()) != host) {
            after?.invoke(false)
            return
        }

        val state = snapshot
        val selectors = state.selectors(host)
        // A late page-finished/refresh callback must not destroy the inspector while a first
        // rule is being picked or saved, including the interval before start() replies.
        if (!forceInstall && !pickerRequested && selectors.isEmpty()) {
            if (saving || installedSelectors == null) {
                after?.invoke(true)
                return
            }
            // evaluateJavascript runs in order, so the flag tracks the last queued install/destroy, not callbacks.
            installedSelectors = null
            view.evaluateJavascript(
                "(() => { const engine = window[${JSONObject.quote(key)}]; if (engine?.destroy) engine.destroy(); return true; })()",
            ) {
                after?.invoke(page === view && generation == expected)
            }
            return
        }

        val quotedKey = JSONObject.quote(key)
        val quotedHost = JSONObject.quote(host)
        fun stillCurrent(): Boolean {
            if (page !== view || generation != expected) { after?.invoke(false); return false }
            if (snapshot !== state) { applyToPage(forceInstall, after); return false }
            return true
        }
        fun install() {
            scope.launch(Dispatchers.Main.immediate) {
                val source = script.await()
                if (!stillCurrent()) return@launch
                // Queue destroy() behind a pending install even if the callback has not returned.
                installedSelectors = selectors
                val values = JSONArray(selectors).toString()
                view.evaluateJavascript("($source)($quotedKey,$values,$quotedHost)") { value ->
                    after?.invoke(page === view && generation == expected && value == "true")
                }
            }
        }
        // Commit, finish, resume and picker validation may all target the same document.
        // Probe the actual stylesheet before reusing it. A replaced document or style
        // goes through a fresh installation even when the URL is unchanged.
        if (installedSelectors == selectors) {
            view.evaluateJavascript("window[$quotedKey]?.current?.($quotedHost)") { value ->
                if (!stillCurrent()) return@evaluateJavascript
                if (value == "true") after?.invoke(true) else install()
            }
        } else install()
    }
    fun startPicker() {
        if (!snapshot.active(site)) return
        sheet = false
        clearFeedback()
        val epoch = ++pickerEpoch
        pickerRequested = true
        applyToPage(forceInstall = true) { applied ->
            if (epoch != pickerEpoch) {
                applyToPage()
                return@applyToPage
            }
            if (applied) command("start")
            else {
                pickerRequested = false
                notice = Notice("当前页面暂不能点选，请加载完成后重试。", autoDismiss = false)
            }
        }
    }

    fun stopPicker() {
        val requested = pickerRequested
        pickerEpoch++
        pickerRequested = false
        pollPending = false
        if (requested && notice?.autoDismiss == false) clearFeedback()
        if (requested) page?.evaluateJavascript("window[${JSONObject.quote(key)}]?.stop()", null)
        picker = PickerState()
        if (requested && !saving && installedSelectors?.isEmpty() == true) applyToPage()
    }

    fun poll() { if (picker.active && !pollPending) { pollPending = true; command("state") } }
    fun adjust(delta: Int) = command("adjust", if (delta > 0) "1" else "-1")
    fun preview() = command("preview")

    private fun evaluate(method: String, args: String = "", result: (JSONObject?) -> Unit) {
        val view = page ?: run { result(null); return }
        val expected = generation
        view.evaluateJavascript("window[${JSONObject.quote(key)}]?.$method($args)") { raw ->
            result(if (page === view && expected == generation) runCatching { JSONObject(raw ?: "null") }.getOrNull() else null)
        }
    }

    private fun command(method: String, args: String = "") {
        val epoch = pickerEpoch
        evaluate(method, args) { data ->
            if (epoch != pickerEpoch) return@evaluate
            if (method == "state") pollPending = false
            if (data == null) { pickerRequested = false; picker = PickerState(); return@evaluate }
            pickerRequested = data.optBoolean("active")
            picker = PickerState(
                active = data.optBoolean("active"), selector = data.optString("selector").take(1024),
                count = data.optInt("count").coerceIn(0, 100000), warning = data.optString("warning").take(160),
                preview = data.optBoolean("preview"), canShrink = data.optBoolean("canShrink"), canExpand = data.optBoolean("canExpand"),
            )
        }
    }

    fun savePicker() {
        if (!picker.active || !picker.preview || picker.count <= 0) return
        val epoch = pickerEpoch
        save(BrowserFilterRule(site = site, value = picker.selector, source = BrowserFilterSource.Picker)) { failure ->
            if (failure != null && epoch == pickerEpoch) {
                notice = Notice(failure, autoDismiss = false)
                poll()
            }
        }
    }

    fun save(input: BrowserFilterRule, completion: (String?) -> Unit) {
        if (saving) { completion("正在保存，请稍候。"); return }
        saving = true
        val savePage = page
        val expectedGeneration = generation
        val previewEpoch = if (input.source == BrowserFilterSource.Picker && picker.active) pickerEpoch else null
        var finished = false
        var timeout: Runnable? = null
        fun result(message: String?) {
            if (finished) return
            finished = true
            timeout?.let { savePage?.removeCallbacks(it) }
            saving = false
            if (generation == expectedGeneration && !pickerRequested && installedSelectors != null &&
                snapshot.selectors(site).isEmpty()) applyToPage()
            completion(message)
        }
        val rule = BrowserFilterValidation.normalize(input)
        if (rule == null) { result("网站域名或规则格式不正确。"); return }
        val latest = store.read()
        if (latest.rules.size >= BrowserFilterValidation.MAX_RULES && latest.rules.none { it.id == rule.id }) {
            result("最多保存 ${BrowserFilterValidation.MAX_RULES} 条规则，请先整理现有规则。"); return
        }
        if (latest.rules.any { it.id != rule.id && it.site == rule.site && it.kind == rule.kind && it.value == rule.value }) {
            result("此规则已存在，请在规则列表中启用或编辑。"); return
        }
        fun commit() {
            if (finished) return
            if (generation != expectedGeneration) { result("页面已变化，请重新选择网站。"); return }
            if (previewEpoch != null && (previewEpoch != pickerEpoch || !picker.preview || picker.selector != rule.value)) {
                result("选择已变化，请重新预览。")
                return
            }
            val current = store.read()
            if (current != latest) { result("规则已变更，请重新确认。"); return }
            clearFeedback()
            change { state ->
                val rules = if (state.rules.any { it.id == rule.id }) {
                    state.rules.map { if (it.id == rule.id) rule else it }
                } else state.rules + rule
                state.copy(rules = rules)
            }
            notice = Notice(when {
                !snapshot.active(rule.site) || !rule.enabled -> "规则已保存，启用后生效"
                rule.kind == BrowserFilterKind.NetworkHost -> "已保存，新请求生效，刷新可重新加载页面"
                rule.site != site -> "已保存到 " + rule.site
                else -> "已对此网站生效"
            })
            result(null)
        }
        if (rule.kind == BrowserFilterKind.Cosmetic && rule.site == site) {
            timeout = Runnable { result("页面未响应，请稍后重试。") }.also { savePage?.postDelayed(it, 5000) }
            // Validation needs inspect() even before this site has a saved selector. The ordinary
            // page-apply path skips an empty engine, or destroys the picker's engine before saving.
            applyToPage(forceInstall = true) { applied ->
                if (finished) return@applyToPage
                if (!applied) { result("页面暂不可用，请加载完成后重试。"); return@applyToPage }
                evaluate(if (previewEpoch != null) "confirmPreview" else "inspect", JSONObject.quote(rule.value)) { checked ->
                    if (finished) return@evaluate
                    if (checked?.optBoolean("valid") != true) result(checked?.optString("message") ?: "页面已变化，请重新打开后保存。")
                    else if (rule.source == BrowserFilterSource.Picker && checked.optInt("count") <= 0) result("页面已变化，请重新选择。")
                    else commit()
                }
            }
        } else commit()
    }

    fun delete(rule: BrowserFilterRule) {
        clearFeedback()
        change { state -> state.copy(rules = state.rules.filterNot { it.id == rule.id }) }
        notice = Notice("规则已删除")
    }

    fun resetPicked() {
        clearFeedback()
        val host = site
        change { state -> state.copy(rules = state.rules.filterNot { it.site == host && it.source == BrowserFilterSource.Picker }) }
        notice = Notice("此网站的点选规则已清除")
    }

    fun undoLast() {
        val edit = undo ?: return
        clearFeedback()
        val current = store.read()
        // Another window may have edited the same rule or filled the rule limit.
        // Do not replace its work. Keep the latest switches and site exceptions.
        if (current.rules != edit.after) {
            publish(current)
            notice = Notice("规则已在其他窗口变更，无法撤销")
            return
        }
        val restored = current.copy(rules = edit.before)
        store.write(restored)
        publish(restored)
        notice = Notice("已撤销")
    }

    // A timeout or a close tap hides only the banner. The sheet owns a second undo entry.
    fun dismissNotice() { notice = null }

    private fun clearFeedback() {
        dismissNotice()
        undo = null
    }

    private fun newKey() = "__toolbox_filter_" + UUID.randomUUID().toString().replace("-", "")

    private companion object {
        const val CountPublishMs = 250L
    }
}
