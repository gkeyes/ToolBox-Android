package io.toolbox.host.settings

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.host.BuildConfig
import io.toolbox.host.runtime.NetworkStreamCancellation

internal class HttpAccess(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("host_network", Context.MODE_PRIVATE)

    fun enabled(): Boolean = prefs.getBoolean("allow_http", BuildConfig.BUILD_TYPE == "localHttp")

    fun setEnabled(value: Boolean) {
        prefs.edit().putBoolean("allow_http", value).apply()
        if (!value) NetworkStreamCancellation.cancelAll()
    }
}

@Composable
internal fun HttpAccessRow() {
    val context = LocalContext.current
    val access = remember(context) { HttpAccess(context) }
    var enabled by remember(access) { mutableStateOf(access.enabled()) }
    SettingsSwitchRow(
        title = "允许 HTTP",
        summary = "已获网络权限的工具可访问任意 HTTP 地址。HTTP 明文传输，请勿发送敏感信息。",
        checked = enabled, enabled = true,
        icon = ToolBoxIconKey.Globe, tint = SettingsIconTint.Blue,
        modifier = Modifier.testTag("settings_allow_http"),
        onCheckedChange = { value ->
            access.setEnabled(value)
            enabled = value
        },
    )
}
