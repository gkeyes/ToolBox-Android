package io.toolbox.tool.runtime

import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first

data class RuntimePresentationState(
    val generation: String,
    val revision: Long,
    val foreground: Boolean,
    val closing: Boolean,
    val performanceMode: Boolean = false,
    val performanceTier: String = RuntimePresentationCoordinator.PERFORMANCE_TIER_FULL,
)

interface RuntimeLifecycleHandler {
    fun stateValue(): RpcValue.ObjectValue
    fun checkMethodAvailable(method: String)
    fun acknowledgeEvents(sequence: Long)
    fun completeFlush(token: String, saved: Boolean)
}

/** One state and one close ticket for the lifetime of a bridge generation. */
internal class RuntimePresentationCoordinator(
    private val generation: String,
    private val nowMillis: () -> Long,
) {
    data class CloseTicket(
        val token: String,
        val deadline: Long?,
        val result: CompletableDeferred<Boolean> = CompletableDeferred(),
    )

    private var current = RuntimePresentationState(generation, 0, foreground = false, closing = false)
    private var closeTicket: CloseTicket? = null
    private var writesSealed = false
    private val pendingWrites = MutableStateFlow(0)
    private val openForEvents = MutableStateFlow(true)

    // Reserve before dispatch/JSON parsing, so unparsed admitted writes are inside the cutoff.
    @Synchronized fun admitOrdinaryRequest(): Boolean {
        if (writesSealed) return false
        pendingWrites.value += 1
        return true
    }

    @Synchronized fun releaseOrdinaryRequest() {
        check(pendingWrites.value > 0)
        pendingWrites.value -= 1
    }

    suspend fun awaitWrites() { pendingWrites.first { it == 0 } }
    suspend fun awaitOpenForEvents() { openForEvents.first { it } }

    @Synchronized fun state(): RuntimePresentationState = current

    @Synchronized fun setForeground(foreground: Boolean): Boolean {
        if (current.foreground == foreground) return false
        current = current.copy(revision = current.revision + 1, foreground = foreground)
        return true
    }

    @Synchronized fun setPerformanceMode(performanceMode: Boolean): Boolean =
        setPerformanceTier(if (performanceMode) PERFORMANCE_TIER_LIGHT else PERFORMANCE_TIER_FULL)

    @Synchronized fun setPerformanceTier(tier: String): Boolean {
        val normalized = normalizePerformanceTier(tier)
        val lowPower = normalized == PERFORMANCE_TIER_LIGHT || normalized == PERFORMANCE_TIER_EXTREME
        if (current.performanceTier == normalized && current.performanceMode == lowPower) return false
        current = current.copy(
            revision = current.revision + 1,
            performanceMode = lowPower,
            performanceTier = normalized,
        )
        return true
    }

    @Synchronized fun beginClose(timeoutMillis: Long? = CLOSE_TIMEOUT_MILLIS): CloseTicket {
        closeTicket?.let { return it }
        return CloseTicket(UUID.randomUUID().toString(), timeoutMillis?.let { nowMillis() + it }).also {
            closeTicket = it
            openForEvents.value = false
            current = current.copy(revision = current.revision + 1, closing = true)
        }
    }

    @Synchronized fun isCurrent(ticket: CloseTicket): Boolean = closeTicket === ticket

    @Synchronized fun cancelClose() { closeTicket?.let(::cancelClose) }

    @Synchronized fun cancelClose(ticket: CloseTicket) {
        if (closeTicket !== ticket) return
        ticket.result.complete(false)
        closeTicket = null
        writesSealed = false
        openForEvents.value = true
        current = current.copy(revision = current.revision + 1, closing = false)
    }

    @Synchronized fun completeFlush(token: String, saved: Boolean) {
        val ticket = closeTicket
        if (ticket == null || ticket.token != token || (ticket.deadline != null && nowMillis() > ticket.deadline)) {
            throw RuntimeHandlerException(RuntimeRpcErrorCode.CANCELLED, "The close request is no longer current")
        }
        if (ticket.result.isCompleted) {
            throw RuntimeHandlerException(RuntimeRpcErrorCode.CANCELLED, "The close request was already acknowledged")
        }
        if (saved) writesSealed = true
        ticket.result.complete(saved)
    }

    @Synchronized fun release() {
        closeTicket?.result?.complete(false)
        closeTicket = null
        openForEvents.value = true
    }

    @Synchronized fun stateValue(): RpcValue.ObjectValue = RpcValue.ObjectValue(buildMap {
        put("generation", RpcValue.StringValue(generation))
        put("revision", RpcValue.Number(current.revision.toDouble()))
        put("foreground", RpcValue.Bool(current.foreground))
        put("closing", RpcValue.Bool(current.closing))
        put("performanceMode", RpcValue.Bool(current.performanceMode))
        put("performanceTier", RpcValue.StringValue(current.performanceTier))
        closeTicket?.let { put("closeToken", RpcValue.StringValue(it.token)) }
    })

    @Synchronized fun checkMethodAvailable(method: String) {
        if (current.closing && method !in CLOSE_METHODS) {
            throw RuntimeHandlerException(RuntimeRpcErrorCode.SESSION_ENDED, "The tool is saving before closing")
        }
    }

    companion object {
        const val CLOSE_TIMEOUT_MILLIS = 2_000L
        const val PERFORMANCE_TIER_FULL = "full"
        const val PERFORMANCE_TIER_FROSTED = "frosted"
        const val PERFORMANCE_TIER_LIGHT = "light"
        const val PERFORMANCE_TIER_EXTREME = "extreme"
        private val VALID_PERFORMANCE_TIERS = setOf(
            PERFORMANCE_TIER_FULL,
            PERFORMANCE_TIER_FROSTED,
            PERFORMANCE_TIER_LIGHT,
            PERFORMANCE_TIER_EXTREME,
        )

        fun normalizePerformanceTier(tier: String?): String =
            tier?.lowercase()?.takeIf { it in VALID_PERFORMANCE_TIERS } ?: PERFORMANCE_TIER_FULL
        val CLEANUP_METHODS = setOf("network.closeMedia", "browser.closeEmbedded", "share.image.cancel")
        val CONTROL_METHODS = setOf("ready", "runtime.getState", "runtime.ackEvents", "runtime.flushComplete") + CLEANUP_METHODS
        private val CLOSE_METHODS = CONTROL_METHODS + setOf(
            "network.cancelStream", "storage.get", "storage.getMany", "storage.apply", "storage.set",
            "storage.remove", "storage.keys", "storage.clear",
            "storage.records.get", "storage.records.put", "storage.records.patch", "storage.records.delete",
            "storage.records.query", "storage.records.counts", "storage.records.clear",
            "storage.secure.get", "storage.secure.set", "storage.secure.remove", "background.stop",
        )
        val WRITE_METHODS = setOf(
            "storage.apply", "storage.set", "storage.remove", "storage.clear",
            "storage.records.put", "storage.records.patch", "storage.records.delete", "storage.records.clear",
            "storage.secure.set", "storage.secure.remove", "background.stop",
        )
    }
}
