# ToolBox 组件选型与回归依据

## 已在项目中复用

| 场景 | 复用对象 | 落点与验收 |
| --- | --- | --- |
| 软件更新 | [AndroidX 刷新指示器](https://android.googlesource.com/platform/frameworks/support/+/f64463fa807a7660309f371e7fa4eb2a6179738b/compose/material/material/src/commonMain/kotlin/androidx/compose/material/pullrefresh/PullRefreshIndicator.kt) 的状态切换思路、[Compose 图层动画](https://developer.android.com/develop/ui/compose/animation/quick-guide)和[文字对齐线](https://developer.android.com/develop/ui/compose/layouts/alignment-lines) | 在现有 ToolBoxBanner 里让刷新状态控制旋转。图标占位固定，按第一行文字居中。用两倍字号、两帧图标和带时间的结果页检查。 |
| 首页运行卡 | 已接入的 [Kyant Backdrop](https://github.com/Kyant0/AndroidLiquidGlass) 和宿主会话投影 | 共用玻璃、按压反馈与运行角标。运行卡从同一次报告读取主副文案，停止按钮保持独立。验证 320 dp 下的大字号、停止与重开操作。 |
| 继续阅读 | 现有 React Virtuoso 列表头、ToolBox 缓存与路由，对照 [Readium 定位模型](https://github.com/readium/architecture/blob/master/models/locators/best-practices/format.md) | 记录文章 ID、段落序号与段内位置，找不到锚点时退回阅读比例。用离线重开、换账号、删除缓存、折叠屏展开验证。没有引入 EPUB 运行时。 |
| 广告点选 | 参考 [finder](https://github.com/antonmedv/finder) 和 [css-selector-generator](https://github.com/fczbkk/css-selector-generator) 的选择器优先级 | 沿用 ToolBox 点选器与预览校验。先查稳定结构，位置作为兜底。回归用例在同类型元素前插入兄弟，检查正文仍可见。 |
| 运行记录 | [Room 异步查询](https://developer.android.com/training/data-storage/room/async-queries)、[AndroidX WorkInfo 的运行时间语义](https://developer.android.com/reference/kotlin/androidx/work/WorkInfo) | 会话和定时任务分别聚合，按工具合并。不同表独立观察，界面关闭后取消收集。下次预计仅用于显示，不改变调度，不代表一定准点。 |
| 订阅交接 | 已有 RSS 探测复制入口、宿主剪贴板权限和 NextFlux 分类表单 | 显式复制或输入单个订阅链接，预览时只查本地缓存，保存时才创建订阅。链接含常见鉴权参数时，复制前确认，预览时折叠。拒绝剪贴板权限仍可手动输入。 |

## 需要实测再决定的模块

- [Mozilla Android Components](https://github.com/mozilla-mobile/firefox-android/blob/main/docs/components.md) 将浏览器工具栏、会话和查找拆开。可沿用这种职责划分。ToolBox 已有独立 WebView 进程，后续优先验证旋转、历史栈变化、折叠与全屏退出时的状态同步。
- [Brave adblock-rust](https://github.com/brave/adblock-rust) 提供网络和元素过滤能力。当前点选只需要有限的 CSS 规则。引入整套过滤列表前，应先在隔离样例上比较误屏蔽、规则加载耗时、内存与各 ABI 的包体积，同时核对库与规则列表各自的许可。
- [Android 自适应列表与详情](https://developer.android.com/develop/ui/compose/layouts/adaptive/list-detail) 可用于宿主双栏布局。NextFlux 正文由 WebView 渲染，继续保留当前虚拟列表，验证窗口变化前后的段落和列表选择。

上表将直接使用的组件与借鉴的设计分别说明。本轮没有复制第三方源码，也没有为这些改动增加生产依赖。
