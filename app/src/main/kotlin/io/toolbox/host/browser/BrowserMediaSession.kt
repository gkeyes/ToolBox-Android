package io.toolbox.host.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Owned by one diagnostics sheet. All access, including WebView replies, is on the UI thread. */
internal class BrowserMediaSession {
    var visible by mutableStateOf(false)
        private set
    var running by mutableStateOf(false)
        private set
    var report by mutableStateOf("")
        private set
    var capturing = false
        private set
    private var epoch = 0
    private val events = ArrayDeque<String>()
    private var settle: Job? = null
    private var timeout: Job? = null

    fun start(scope: CoroutineScope) {
        dismiss()
        visible = true
        running = true
        capturing = true
        report = "正在重新加载网页并捕获媒体错误…"
        // A renderer may never deliver onPageFinished or the evaluateJavascript result.
        timeout = scope.launch {
            delay(30_000L)
            if (running) finish("网页未及时返回诊断结果，请在加载完成后重新诊断。")
        }
    }

    fun documentStarted() {
        if (!visible) return
        if (!running) {
            dismiss()
            return
        }
        // Redirects and reloads supersede both the delayed read and an in-flight DOM result.
        epoch++
        settle?.cancel()
        settle = null
        events.clear()
        capturing = true
    }

    fun record(event: String) {
        if (!capturing) return
        if (events.size >= 30) events.removeFirst()
        events.addLast(event)
    }

    fun pageFinished(scope: CoroutineScope, collect: (Int) -> Unit) {
        if (!capturing) return
        val request = epoch
        settle?.cancel()
        settle = scope.launch {
            delay(2_500L)
            if (!capturing || !isCurrent(request)) return@launch
            settle = null
            capturing = false
            collect(request)
        }
    }

    fun isCurrent(request: Int) = request == epoch && running

    /** Check ownership before decoding the DOM payload or allocating the combined report. */
    fun publish(request: Int, build: (List<String>) -> String) {
        if (isCurrent(request) && !capturing) finish(build(events))
    }

    fun dismiss() {
        visible = false
        finish("")
    }

    private fun finish(text: String) {
        epoch++
        settle?.cancel()
        settle = null
        timeout?.cancel()
        timeout = null
        capturing = false
        running = false
        events.clear()
        report = text
    }
}
