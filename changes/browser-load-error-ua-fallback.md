---
bump: patch
---
内置浏览器默认改为 Android WebView 真实身份（旧 chrome_mobile 自动迁移，仍可手动切换 Chrome Mobile/Desktop）；明确选择 Chrome Mobile 时若连接被重置/拦截，自动改用 Android WebView 重试一次且不循环、不改存储；失败页显示具体原因、域名与 WebView 错误码，并忽略 ERR_ABORTED 重定向误报。
