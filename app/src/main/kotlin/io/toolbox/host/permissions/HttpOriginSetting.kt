package io.toolbox.host.permissions

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.toolbox.core.data.ToolVersion
import io.toolbox.core.ui.component.*
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import io.toolbox.host.settings.SettingsIconTint
import io.toolbox.host.settings.SettingsSwitchRow

@Composable
internal fun HttpOriginSetting(version: ToolVersion, enabled: Boolean) {
    val context = LocalContext.current
    val grants = remember(context) { HttpGrants(context) }
    var current by remember(version) { mutableStateOf(grants.get(version)) }
    var editing by remember(version) { mutableStateOf(false) }
    SettingsSwitchRow(
        title = "允许指定地址使用 HTTP",
        summary = current?.toString() ?: "默认仅允许 HTTPS。开启后仅对当前版本生效。",
        checked = current != null, enabled = enabled,
        icon = ToolBoxIconKey.Globe, tint = SettingsIconTint.Blue,
        modifier = Modifier.testTag("http_origin_toggle"),
        onCheckedChange = { checked ->
            if (checked) editing = true
            else {
                grants.remove(version.toolId)
                current = null
            }
        },
    )
    if (current != null) {
        ToolBoxTextButton("修改地址", { editing = true },
            Modifier.padding(start = 58.dp, bottom = 8.dp), enabled = enabled)
    }
    if (editing && enabled) {
        var draft by remember(version) { mutableStateOf(current?.toString() ?: "http://127.0.0.1:3018") }
        val url = HttpGrants.parse(draft)
        ToolBoxModalDialog({ editing = false }, title = "允许 HTTP 访问") {
            val colors = ToolBoxThemeTokens.colors
            val styles = ToolBoxThemeTokens.textStyles
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                ToolBoxText("允许这个工具访问指定地址", style = styles.title.copy(color = colors.textPrimary))
                ToolBoxText("HTTP 为明文传输。只填写可信服务器的地址和端口，不要填写账号、密码或路径。该授权适用于此地址的所有接口。",
                    style = styles.body.copy(color = colors.textSecondary))
                BasicTextField(
                    value = draft, onValueChange = { draft = it.take(512) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    textStyle = styles.body.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.primary),
                    modifier = Modifier.fillMaxWidth().background(colors.surfaceMuted)
                        .padding(horizontal = 12.dp, vertical = 14.dp).testTag("http_origin_input"),
                )
                ToolBoxText(url?.let { "允许访问 $it" } ?: "请输入有效地址，例如 http://127.0.0.1:3018",
                    style = styles.label.copy(color = colors.textSecondary))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    ToolBoxSecondaryButton("取消", { editing = false }, Modifier.weight(1f))
                    ToolBoxPrimaryButton("允许", {
                        if (url != null) {
                            grants.allow(version, url)
                            current = url
                            editing = false
                        }
                    }, Modifier.weight(1f), enabled = url != null)
                }
            }
        }
    }
}
