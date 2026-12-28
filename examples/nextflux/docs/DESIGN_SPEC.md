# NextFlux 设计规范（DESIGN_SPEC）

> 范围：`examples/nextflux`。本文是 P0-B 的产出，用于约束 P1（CSS 基础设施）、P2（组件收敛）、P3（页面布局）和 P4（打磨）。
> 依据：界面审核 `nextflux-ui-audit.md` 第五节 P0-B、第六节“已确认的决策”；代码基线为当前 worktree 的 `src/design/tokens.css`、`ios27.css`、`glass-buttons.css`、`lens-host.css`、`panel-glass.css`、`reader.css`、`index.css`、`src/components/**`，宿主侧为 `core-ui/src/main/java/io/toolbox/core/ui/theme/ToolBoxTheme.kt` 与 `scripts/ci/glass_tokens.py`。
> 本规范不修改任何源码。P0-A 的基线测试文件（`test/browser/visual.spec.js`、`playwright.config.js`、`VISUAL_BASELINE.md`）由并行任务维护。

---

## 0. 决策摘要

1. **视觉方向**：iOS 27 / 液态玻璃风格。系统字体、分组灰底 + 白色内嵌卡片、发丝线分隔、系统蓝 accent、浮动玻璃胶囊。
2. **玻璃只用于浮动界面框架**：顶栏按钮与筛选胶囊、Dock、朗读播放器、浮动滚动指示器、菜单、Sheet / Dialog、Toast、图片查看器工具条。**内容区不使用玻璃**：列表卡片、分组行、文章正文、设置分组卡、表单、正文区和内容按钮全部用平面材质。
3. **两级玻璃 token**：`chrome`（轻、折射，用于浮动控件）与 `menu`（重、无折射，用于面板/弹层）。旧的 `--nf-glass`、`--nf-glass-rim`、`--nf-menu`、`--nf-menu-shadow` 等统一收敛到这两级；`lens.js` 生成的边缘折射只服务 `chrome`。
4. **窗口分级**：`compact < 600`、`medium 600–839`、`expanded ≥ 840`（CSS px）。内容级布局只用这两个断点（600、840）。
5. **分栏默认紧凑列表**：`medium` / `expanded` 分栏时列表默认 `lines` 紧凑分组列表；`auto` 在 `compact` 解析为 `cards`，在 `medium` / `expanded` 解析为 `lines`。`cards` 只作为 compact 窗口可选项。
6. **每个状态只改变一个视觉维度**：详见 §3.10。按下反馈分两类：可缩放控件用 `scale`（弹簧），行 / 卡片 / 菜单项用 state layer（只改背景叠加）。取消同时叠加缩放 + 变亮 + 高光。
7. **触控目标 ≥ 48px**：以宿主 `--tbx-touchTarget: 48px` 为准。视觉可以是 44px，但可点击区域必须是 ≥ 48×48，相邻目标不重叠。
8. **高频操作放下半屏**：Dock / 底部 Sheet / 底部按钮承载返回、翻页、AI 摘要、朗读、收藏、更多。顶栏只放低频动作。单栏阅读不再只依赖左上角关闭；分栏阅读去掉关闭按钮，改为列表点选 + 右滑返回。

---

## 1. 基本原则（P1–P4 的硬规则）

- **单一来源**：`src/design/tokens.css` 是 NextFlux 唯一的 token 源。组件 CSS 不写字面量的 `font-size`、`border-radius`、`z-index`、颜色和 `transition-duration`。
- **变量分层**：公开 token 只用 `--ds-*`；`--nf-*` 只能作为指向 `--ds-*` 的私有别名，不得再定义独立的值或新的一套同名概念。最终删除 `--nf-*` 的取值定义。
- **宿主变量优先**：宿主已下发的 `--tbx-*` 必须通过 `--ds-*` 别名使用，见 §2.1。严禁引用不存在的宿主变量（例如 `--tbx-topBar`、`--tbx-primaryButton`、`--tbx-denseRow`、`--tbx-radius-lg` 都不存在）。
- **内容与框架分离**：玻璃只出现在 §2.6 白名单里的浮动界面框架；内容一律用 `--ds-card` / `--ds-raised` / 透明底。主操作按钮（登录、表单提交、Sheet 确认）不再是玻璃按钮。
- **状态不叠加**：一个状态只改一个维度（§3.10）。同一控件不要同时用底色、描边、字重、阴影、缩放来“加强”同一个状态。
- **不使用负 margin 做叠层**：阅读页顶栏、标题区禁止 `margin-block-end: -60px` 这类硬叠；改用正常文档流、栅格和留白。
- **不新增视口修补断点**：335 / 360 / 379 / 620 / 640 / 649 等窄屏修补一律删除；窄容器问题用组件容器查询解决（`container-type` 已有先例：列表头、阅读更多网格）。唯一保留的非内容级断点是导航外壳侧栏常驻判断的 1024px，见 §2.8。
- **可降级**：`prefers-reduced-motion`、`prefers-reduced-transparency`、`html[data-reduce-motion="true"]`、`html[data-nf-perf="true"]` / `data-nf-perf-tier="frosted"` 都必须有明确降级（§2.6、§2.9）。
- **字号倍率设置优先**：`interfaceFontSize`（根字号）、`listFontScale`、`feedFontScale`、阅读器的 `fontSize` / `titleFontSize` 是用户设置，乘在规范字号之上；不得为了规范把它们写死。规范里的 px 是默认档位。

---

## 2. Token 体系

### 2.1 宿主变量桥（`--tbx-*`）

宿主侧定义位于 `core-ui/src/main/java/io/toolbox/core/ui/theme/ToolBoxTheme.kt`；`scripts/ci/glass_tokens.py` 把宿主值写入 `src/design/tokens.css` 末尾的生成块（`/* ToolBox theme defaults ... */`）。**生成器只会写出 tokens.css 里实际用到的 key**，当前 nextflux 生成块里实际存在的只有下面 9 个：

| `--tbx-*` | 宿主值 | 当前/目标用途 |
|---|---|---|
| `--tbx-card` | 26px | 旧 `--ds-radius-card` 兼容别名，**新组件不得使用** |
| `--tbx-control` | 12px | 旧 `--ds-radius-control` / `--ds-radius-row` 兼容别名，**新组件不得使用** |
| `--tbx-sheet` | 34px | **规范值**：`--ds-radius-sheet` |
| `--tbx-button` | 999px | 旧 `--ds-radius-button` 兼容别名；规范值用 `--ds-radius-full: 999px` |
| `--tbx-badge` | 8px | 旧 `--ds-radius-small` 兼容别名，**新组件不得使用** |
| `--tbx-sm` | 12px | **规范值**：`--ds-space-sm` |
| `--tbx-md` | 16px | **规范值**：`--ds-space-md` |
| `--tbx-lg` | 24px | **规范值**：`--ds-space-lg` |
| `--tbx-touchTarget` | 48px | **规范值**：`--ds-touch-min`（所有命中区） |

`glass_tokens.py` 还认识以下 key，但**当前 tokens.css 未引用因而未生成**。v1 规范不依赖它们；若 P1 要引用，必须先加 `var()` 引用再运行 `python3 scripts/ci/glass_tokens.py`，由生成块追加，不能假定它们现在已经存在：

- 指标：`--tbx-denseSurface`（16px）、`--tbx-blur`（当前 `liquidGlassMaterials` 的 `blurRadius = 2.dp`，生成值为 2px）、`--tbx-body`（1.0625rem）、`--tbx-sectionTitle`（0.8125rem）、`--tbx-headline`（1.0625rem）；
- 调色板（来自 `ToolBoxColorScheme`）：`--tbx-primary`、`--tbx-background`、`--tbx-surface`、`--tbx-textPrimary`、`--tbx-overlay`、`--tbx-opaque`、`--tbx-rim`。

注意：

- 生成器对未知名字会报错（`Missing or unknown theme bindings`）。上面之外的任何 `--tbx-*`（如 `--tbx-topBar = 56px`、`--tbx-primaryButton = 50px`、`--tbx-denseRow`、`--tbx-dialog`、`--tbx-full`）都**不能写**。宿主 Compose 里存在这些尺寸，但没有 CSS 桥；本规范用本地 `--ds-*` 表达，并在此声明来源。
- **颜色角色不直接绑 `--tbx-primary` 等调色板 key**：NextFlux 还有 `stone` / `leaf` / `nord-dark` 主题，靠覆盖 `--background` / `--surface` / `--accent` 工作。若组件直接用 `--tbx-primary`，会锁死浅/深色皮肤，破坏自定义主题。颜色统一走 `--ds-*` → `var(--background/surface/...)`，light/dark 的色值与宿主 `ToolBoxColorScheme` 对齐即可。
- 字体阶梯也不同宿主：宿主 `DefaultTextStyles` 是 34 / 22 / 17 / 17 / 15 / 13 / 12，NextFlux 的 UI 阶梯由审核确定为 11 / 13 / 15 / 17 / 20 / 26 / 34；因此正文、标题等字号不绑 `--tbx-body` 等，保持 `--ds-text-*` 的 rem 阶梯（rem 会跟随 `interfaceFontSize`）。

### 2.2 间距

| token | 值 | 宿主映射 | 用途 |
|---|---|---|---|
| `--ds-space-xxs` | 4px | 本地（宿主 `ToolBoxSpacing.xxs = 4.dp`，无 CSS 桥） | 图标与文字、同组内小间隔 |
| `--ds-space-xs` | 8px | 本地（宿主 `xs = 8.dp`，无 CSS 桥） | 行内组间距、卡片间距（compact cards） |
| `--ds-space-sm` | 12px | `var(--tbx-sm)` | 列表头 padding、组内分隔、菜单项纵向 padding |
| `--ds-space-md` | 16px | `var(--tbx-md)` | 页面左右边距、行左右 padding、面板 padding |
| `--ds-space-20` | 20px | **无宿主 CSS 变量**（宿主 `ToolBoxSpacing.twoHalf = 20.dp`，生成器未下发） | 20px 档：大留白、标题区 |
| `--ds-space-lg` | 24px | `var(--tbx-lg)` | 区块间距、阅读元信息到正文 |
| `--ds-space-xl` | 32px | 本地（宿主 `xl = 32.dp`，无 CSS 桥） | 空状态、页面级留白 |

规则：

- **通用布局间距**（页面左右、栏/组/卡片之间、列表行、表单行、面板内边距）只允许以上 7 个值（4 / 8 / 12 / 16 / 20 / 24 / 32）。`6 / 10 / 13 / 14 / 15 / 18` 等不得作为通用间距使用。
- **组件内部几何**若规范另有明确值（紧凑行纵向 10px、Chip 的 2/10px、Dock 的 6px 内边距与 10px 底部偏移、开关的 2px 内缩等），必须集中为 `tokens.css` 中的组件级 token 或组件文件内的局部常量，且在 §3 中写明；不得借此新增通用间距档位。紧凑行写 `padding-block: var(--ds-row-pad-block); padding-inline: var(--ds-space-md);`。
- 组件尺寸（56px 缩略图、60px Dock、52px 设置行等）不是间距，见各组件规格和 §4，不要硬塞进间距阶梯。

### 2.3 排版

**字体**

- 界面字体：`--ds-font-sans: -apple-system, "SF Pro Text", system-ui, "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif;`（统一现有 `--nf-sans` 与 `App.css`，只保留这一个定义）。
- 阅读正文继续使用用户选择的 `fontFamily`（默认系统栈）；代码块用等宽字体栈。
- 时间、日期、计数、版本号统一 `font-variant-numeric: tabular-nums`（现有 `.ds-tnum`）。
- 字号全部用 rem（跟随 `interfaceFontSize`）；行高用无单位值 token。

**7 级 UI 字阶**（去掉 12 与 14；字号与字重分离）

| token | 值 | 常见字重 | 用途 |
|---|---|---|---|
| `--ds-text-caption` | 0.6875rem = 11px | 400 / 500 | 角标、计数、Dock 标签、阅读时间等辅助信息 |
| `--ds-text-footnote` | 0.8125rem = 13px | 400 / 500 / 600 | 元信息、来源、时间、设置副标题、Section 标题、标签页 |
| `--ds-text-body` | 0.9375rem = 15px | 400 / 600 | UI 正文、输入、菜单项、**紧凑分组行标题（600）**、按钮文本 |
| `--ds-text-headline` | 1.0625rem = 17px | 400 / 600 | 顶栏标题、Sheet 标题、设置行标题、**cards 样式标题（600）** |
| `--ds-text-title` | 1.25rem = 20px | 600 | 页面/分组标题 |
| `--ds-text-reader-title` | 1.625rem = 26px | 700 | 阅读页文章标题默认值（实际由 `titleFontSize` 计算，默认 1.6 × 16 = 25.6px ≈ 26，落在 26–28 区间） |
| `--ds-text-large-title` | 2.125rem = 34px | 700 | 大标题（设置、登录、Today 页首） |

**字重**：只允许 400 / 500 / 600 / 700。现有中间值的迁移规则：450→400，550→500，650→600，680→700，740/750→700。

**行高**

| token | 值 | 用途 |
|---|---|---|
| `--ds-leading-tight` | 1.25 | 大标题、页面标题、卡片/列表标题、阅读标题 |
| `--ds-leading-ui` | 1.3 | 单行控件、行标题、元信息、Chip、Dock 标签、顶栏标题 |
| `--ds-leading-copy` | 1.45 | 多行 UI 文案、列表 preview、Banner、Sheet 描述、设置副标题 |
| `--ds-leading-reader` | 1.8 | 文章正文默认行高（见下，用户可调 1.2–2.5） |
| `--ds-leading-reader-heading` | 1.35 | 文章内 h1–h6 |

**阅读正文**

- 正文字号默认 **16px**（用户可调 14–24，步进 2），不套 UI 的 15px 阶梯；行高默认 **1.8**（用户设置 `lineHeight` 默认 1.8，可调 1.2–2.5）。审核骨架写的“正文 1.75”保留为设计取向，但**不覆盖**现有默认 1.8，避免把用户默认阅读偏好改掉。
- 文案宽度默认 65ch（用户可设 50–80ch）；代码块、图片、表格不得溢出正文列，表格横向滚动。
- 段落节奏：`margin-block: 0 1.08em`；**默认只用段间距，不首行缩进**。“首行缩进”只作为可选设置（现有 `data-reading-indent`），不能与段间距叠成两套分段。
- 标题：`font-weight: 600`（不再用 650），行高 `--ds-leading-reader-heading`；标题上 1.5em / 下 0.62em 按现有 typography.css 保持。
- 文章标题：`--ds-text-reader-title` 档位，实际尺寸继续由 `titleFontSize × 正文字号` 计算，默认 26px 左右；行高 1.25；标题最多 5 行（用户设置）。
- 阅读页垂直节奏：**标题 → 元信息 12px（`--ds-space-sm`）**，**元信息 → 正文 24px（`--ds-space-lg`）**；顶部工具栏与正文列共用左边线，不通过负 margin 重叠（见 §3.6）。
- 媒体：图片 / 视频 / 代码块圆角 `--ds-radius-md`（14px）；图注 0.84em、行高 1.55、次要色。正文内链接用 accent + 下划线，不另加边框底噪。

**用户字号倍率**

- `--nf-list-scale`、`--nf-feed-scale` 仍是列表/订阅源字号倍率设置，乘在对应 token 上（`calc(var(--ds-text-*) * var(--nf-list-scale))`）。它们是用户设置而非设计值，在 P1 迁到 `--ds-*` 命名后再统一改名。
- 阅读器 `fontSize` 仍按 px 应用在正文容器；标题按 `titleFontSize` 应用；界面 `interfaceFontSize` 改变根字号，rem token 自动跟随。

**弃用**：`--ds-text-subhead`（13）→ `--ds-text-footnote`；`--ds-text-section`（12）→ `--ds-text-footnote`；`--ds-text-collapsed-title`（17）→ `--ds-text-headline`；`--ds-text-large-title` 旧值（24）→ 34。P1 为保持截图不变可暂留旧名/旧值，P2/P3 组件切换后删除。

### 2.4 圆角

**规范阶梯**（审核骨架，必要时按现有实现调整并记录）

| token | 值 | 用途 | 宿主映射 / 说明 |
|---|---|---|---|
| `--ds-radius-xs` | 6px | 代码块、小型图标底、内联小标签 | 无宿主 CSS 变量（现有 6/7/8/11/12/13 收敛到此或 sm） |
| `--ds-radius-sm` | 10px | 56px 缩略图、正文小图、嵌套小卡、列表内图片 | 无宿主 CSS 变量 |
| `--ds-radius-md` | 14px | 输入框/选择器、菜单项、更多功能格、阅读大图 | 与 `ios27.css` 现有字段 14px 一致；替换 `.input` 的 14 字面量 |
| `--ds-radius-lg` | 20px | 列表卡片、分组卡、菜单 / 弹出面板 | 审核指定的卡片收敛值；旧 22px / 26px → 此值 |
| `--ds-radius-sheet` | `var(--tbx-sheet)` = 34px | Sheet / Dialog | **对骨架的调整**：骨架写 28，但宿主 `--tbx-sheet` 是 34，且现有浮动 Sheet 38 / 对话框 34；取宿主 34，保持 App 内外一致 |
| `--ds-radius-full` | 999px | 胶囊按钮、Chip、Dock、分段指示器、开关、圆形图标按钮 | 与旧 `--tbx-button`（999）等值；旧 `--ds-radius-button` 保留为一轮兼容别名 |

**宿主旧别名（P1 过渡期内保留定义，新组件不得使用）**

| 旧 token | 值 / 宿主映射 | 迁移到 |
|---|---|---|
| `--ds-radius-card` | `var(--tbx-card)` = 26px | `--ds-radius-lg`（20） |
| `--ds-radius-control` | `var(--tbx-control)` = 12px | `--ds-radius-md`（14） |
| `--ds-radius-row` | `var(--tbx-control)` = 12px | 行本身无圆角；由分组卡 `--ds-radius-lg` 裁剪 |
| `--ds-radius-small` | `var(--tbx-badge)` = 8px | `--ds-radius-xs`（6，小图标）/ `--ds-radius-sm`（10，图片） |
| `--ds-radius-button` | `var(--tbx-button)` = 999px | `--ds-radius-full` |

> 保留这些兼容别名不会违反“单一来源”：它们的值仍来自宿主 `--tbx-*`。P4 清理完所有引用后，可只保留 `--ds-radius-sheet: var(--tbx-sheet)` 这一处必要桥接；`--tbx-card` / `--tbx-control` / `--tbx-badge` / `--tbx-button` 届时由生成器自然停止输出。

### 2.5 颜色角色

所有组件颜色只能通过以下角色取值；字面量只允许出现在 `tokens.css` 的调色板定义中。light/dark 值已与宿主 `ToolBoxColorScheme` 对齐；`stone` / `leaf` / `nord-dark` 继续由主题覆盖 `--background` / `--surface` / `--accent` 等底层变量。

| 角色 token | 来源 | light / dark（iOS27 皮肤） | 用途 |
|---|---|---|---|
| `--ds-page` | `var(--background)` | `#F2F2F7` / `#000000` | 页面、分组底、Sheet 内容底 |
| `--ds-card` | `var(--surface)` | `#FFFFFF` / `#1C1C1E` | 卡片、分组卡、输入底的可读表面 |
| `--ds-raised` | `var(--overlay)` | `#FFFFFF` / `#2C2C2E` | Sheet 内分组卡、抬升表面、玻璃降级后的实心面 |
| `--ds-field` | `var(--field-background)` | `rgb(118 118 128 / .12)` / `rgb(118 118 128 / .24)` | 分段控件底、输入框填充 |
| `--ds-reader` | 现有 tokens.css 值 | `#FFFFFF` / `#0E0E10` | 阅读区纸面 |
| `--ds-accent` | `var(--accent)` | `#0064D2` / `#0A84FF` | 主操作、选中、链接、焦点 |
| `--ds-on-accent` | `var(--accent-foreground)` | `#FFFFFF` / `#FFFFFF` | accent 上的文字 / 图标 |
| `--ds-accent-tonal` | `color-mix(accent 12%)` | — | 选中底色、次要按钮底 |
| `--ds-on-surface` + text alpha | `--ds-on-surface` | primary 92% / secondary 75% / tertiary 42% / disabled 38% | 所有文字墨色；**不再有 read / selected 专用文字色** |
| `--ds-hairline` | — | `rgb(60 60 67 / .22)` / `rgb(84 84 88 / .65)` | 发丝线、分隔线、卡片描边 |
| `--ds-scrim` | — | `rgb(0 0 0 / .20)` / `rgb(0 0 0 / .50)` | Sheet / Dialog / 长按菜单遮罩 |
| `--ds-state-layer` | — | `rgb(0 0 0 / .06)` / `rgb(255 255 255 / .06)` | hover / 行按下的背景叠加 |
| `--ds-tone-{success,warning,danger,info,neutral}-{bg,fg}` | — | 现有 tokens.css 值 | 状态 Chip、Banner、语义图标 |
| `--ds-sheet-bg` | 新增（附录 A）：`var(--background)` / `var(--surface)` | `#F2F2F7` / `#1C1C1E` | 玻璃不可用（reduced transparency / 性能模式）时的 Sheet 实心底；跟随 stone/leaf/nord-dark 主题 |
| `--ds-star` | 替换 `--nf-star` | `#F29900` / `#FF9F0A` | 星标 / 收藏状态 |
| `--ds-switch-off` | 替换开关字面量 | `rgb(120 120 128 / .20)` / `rgb(120 120 128 / .36)` | 开关 off 轨道 |
| 危险填充按钮 | 旧 `--nf-btn-danger` 退役 | 直接使用 `var(--danger)` + `var(--danger-foreground)`（P4 校验对比度） | 危险 CTA |

规则：

- 已读 / 选中 / 收藏不再使用独立的灰色、蓝色或 `--nf-read-surface` 背景色；状态用单维度规则表达（§3.10）。
- 新增 `--ds-row-flash`（`accent 14% + ds-card`）只用于列表整行点击闪亮，不是持久选中底色。
- 删除 `--nf-read-title`、`--nf-read-meta`、`--nf-selected-meta`、`--nf-read-surface`、`--nf-secondary`、`--nf-tertiary` 等文字色变量：已读标题用 `--ds-text-secondary`，其余元信息用 `--ds-text-secondary` / `--ds-text-tertiary`。选中不再使用强调条（用户确认：iOS 没有强调条）；点击后整行用 `--ds-row-flash` 提亮，再恢复 `--ds-card`。
- 对比度由 P4 用真实背景（含玻璃上的实心卡片）校验，文本 ≥ 4.5:1；深色下若 `--danger-foreground` 与宿主 `onDanger`（`#3B0A08`）不一致，以对比度测试结论为准调整 tokens，不在组件里写死。

### 2.6 材质、阴影与两级玻璃

**三级材质**

| 级别 | 表现 | 用途 |
|---|---|---|
| flat（平面） | 无模糊、无投影；用 `--ds-card` / `--ds-raised` 填充；可带 0.5px 发丝线 | 内容：列表卡片、分组卡、设置、正文、字段、内容按钮、Chip、分段控件 |
| raised（实心抬升） | 实心 `--ds-raised`；需要与背景分层时加 `--ds-shadow-raised`；无模糊、无折射 | 浮动层在玻璃不可用时的降级；Sheet 内分组卡（实心底、不强制投影）；在内容上必须抬起的实心控件 |
| floating-glass（浮动玻璃） | 只有 `chrome` / `menu` 两个 tier，见下 | 只用于本节的浮动界面框架白名单 |

**阴影 token**

```css
--ds-shadow-flat: none;
--ds-shadow-raised: 0 4px 14px rgb(0 0 0 / 0.10);      /* light */
/* dark */ 0 4px 14px rgb(0 0 0 / 0.40);
```

**两级玻璃 token（目标块，light / dark 都已给出）**

```css
:root {
  /* ① chrome：顶栏图标/胶囊、Dock、朗读播放器、滚动指示器、图片工具条 */
  --ds-glass-chrome-bg: rgb(255 255 255 / 0.48);
  --ds-glass-chrome-rim: inset 0 1px 1px rgb(255 255 255 / 0.95),
    inset 0 -1px 1px rgb(255 255 255 / 0.45),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.60);
  --ds-glass-chrome-shadow: 0 6px 18px rgb(0 0 0 / 0.14);
  --ds-glass-chrome-filter: blur(2px) saturate(180%) brightness(1.05);

  /* ② menu：菜单、Sheet/Dialog、Toast（不折射，模糊更重） */
  --ds-glass-menu-bg: rgb(255 255 255 / 0.84);
  --ds-glass-menu-rim: inset 0 1px 1px rgb(255 255 255 / 0.75),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.75);
  --ds-glass-menu-shadow: 0 18px 50px rgb(0 0 0 / 0.20);
  --ds-glass-menu-filter: blur(24px) saturate(180%);

  --ds-glass-chrome-fallback: var(--ds-card);
  --ds-glass-menu-fallback: var(--ds-sheet-bg);
}
.dark, [data-theme="dark"], [data-theme="nord-dark"] {
  --ds-glass-chrome-bg: rgb(40 40 44 / 0.46);
  --ds-glass-chrome-rim: inset 0 1px 1px rgb(255 255 255 / 0.28),
    inset 0 -1px 1px rgb(255 255 255 / 0.10),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.18);
  --ds-glass-chrome-shadow: 0 6px 18px rgb(0 0 0 / 0.45);
  --ds-glass-menu-bg: rgb(44 44 46 / 0.86);
  --ds-glass-menu-rim: inset 0 1px 1px rgb(255 255 255 / 0.22),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.22);
  --ds-glass-menu-shadow: 0 18px 50px rgb(0 0 0 / 0.55);
  --ds-shadow-raised: 0 4px 14px rgb(0 0 0 / 0.40);
}
```

自定义深色主题 `[data-theme="nord-dark"]` 与 `[data-theme="dark"]`、`.dark` 共用上面这套 dark 值；`stone` / `leaf` 这类浅色主题继承 light 值。

**用法（实现时必须完整使用这些属性，不另加半套）**

- `chrome`：
  ```css
  background: var(--ds-glass-chrome-bg);
  box-shadow: var(--ds-glass-chrome-rim), var(--ds-glass-chrome-shadow);
  -webkit-backdrop-filter: var(--ds-lens, blur(12px)) var(--ds-glass-chrome-filter);
  backdrop-filter: var(--ds-lens, blur(12px)) var(--ds-glass-chrome-filter);
  ```
  其中 `--ds-lens` 是动态变量，由 `design/lens.js` 按元素尺寸写入；不存在时退回 `blur(12px)`。`lens.js` 的 `TARGETS` 只能包含 chrome 表面（列表头触发按钮/筛选胶囊/动作胶囊、Dock、朗读条、滚动指示器、图片工具条按钮），**不得包含**内容按钮、卡片、菜单、Sheet、Toast、正文。`lens.js` 写入的属性名由 `--nf-lens` 改为 `--ds-lens`。
- `menu`：
  ```css
  background: var(--ds-glass-menu-bg);
  box-shadow: var(--ds-glass-menu-rim), var(--ds-glass-menu-shadow);
  -webkit-backdrop-filter: var(--ds-glass-menu-filter);
  backdrop-filter: var(--ds-glass-menu-filter);
  ```
  `menu` **不使用 lens**（`url()` 折射在弹层/Sheet 的合成层里不可靠，现有实现已排除）。Toast 用 `menu` 材质，但圆角为 `--ds-radius-full`。
- 现有 `--nf-glass` / `--nf-glass-rim` / `--nf-glass-inset` / `--nf-glass-drop` / `--nf-glass-filter` → chrome；`--nf-menu` / `--nf-menu-shadow` / `--nf-menu-inset` / `--nf-menu-drop` → menu；`--nf-glass-rim-soft` 这个“小圆按钮专用 rim”删除，关闭圆按钮与其他顶栏图标共用 chrome（`--ds-glass-chrome-rim`），视觉差异在 P2 前后截图中确认。
- **当前被误用为玻璃、规范要求改回平面材质的**：`glass-buttons.css` 里的 primary / secondary / tertiary / danger 填充按钮；`lens.js` 的 `.button...` 目标；登录卡（`nf-auth-card`）、设置分组卡、列表卡、表单字段。只有真正浮在内容之上的框才可用玻璃。
- `AISummary` 是带遮罩的浮动结果面板，归入 **Sheet 类**：用 **menu** tier（不用 chrome 的折射），内部摘要文字按 §2.5/P4 在玻璃上校验对比度；若未来改成内嵌在正文中的摘要卡，则必须改为实心卡。

**降级**

- `@media (prefers-reduced-transparency: reduce)`：chrome 用 `var(--ds-card)`，menu 用 `var(--ds-sheet-bg)`；去掉 `backdrop-filter`，忽略 `--ds-lens`，去掉玻璃投影/边框，保留内容分隔的发丝线。
- `html[data-nf-perf="true"]`（极致性能）：全部玻璃关闭，等价为 flat / raised；保留 0/1px 描边（沿用 `performance.css` 的现有降级）。
- `html[data-nf-perf-tier="frosted"]`（弱化）：保留玻璃，但可降低模糊（沿用 `performance.css` 现有降级）；chrome 的 `--ds-glass-chrome-filter` 与 lens 仍需可用。
- 系统强制颜色（`forced-colors: active`）：玻璃/背景用系统色，控件保留 1px 可见边框。

### 2.7 z-index

| token | 值 | 用途 |
|---|---|---|
| `--ds-z-base` | 0 | 普通内容、滚动列表 |
| `--ds-z-sticky` | 10 | 顶栏（列表/阅读）、需要吸顶的头；切换阴影/发丝线 |
| `--ds-z-dock` | 20 | Dock、朗读播放器（播放器与 Dock 同级，靠 DOM 顺序决定上下） |
| `--ds-z-overlay` | 30 | 长按菜单 scrim/lift、弹出菜单、图片查看器工具条、模态内部靠近滚动内容的关闭按钮 |
| `--ds-z-modal` | 40 | Sheet、Dialog、Alert、全屏转场遮盖层 |
| `--ds-z-toast` | 50 | Toast（含标题过滤提示） |

规则：

- 应用层级（全局）只能使用上面 6 个值。组件内部的 `z-index: 1/2/3/-1` 只允许出现在 `isolation: isolate` 的局部层叠上下文中，不占用全局层级。
- 动画过渡中的临时层也必须占用这 6 层中的一个，不能写 9998/9999：长按菜单 scrim/lift → overlay；标题过滤 Toast → toast；阅读转场遮罩 → modal；连续翻页预览层 → overlay；转场侧阴影 → sticky。
- 全局层之间不要用 `z-index` 解决 DOM 顺序能解决的问题；相同层内按 DOM 顺序。

### 2.8 窗口分级与断点

| 类 | 宽度 | 阅读/列表 | 列表默认（`auto`） | Sheet / 弹层表现 |
|---|---|---|---|---|
| compact | `< 600px` | 单栏；阅读底 Dock | `cards` | 底部浮动 Sheet（任何指针） |
| medium | `600–839px` | 既有双栏（`READER_MIN_WIDTH = 600`）；列表 + 正文 | `lines` | 底部 Sheet（任何指针）；居中 Dialog 从 expanded 才开始 |
| expanded | `≥ 840px` | 双栏；列表默认紧凑分组列表 | `lines` | fine 指针 → 居中 Dialog / 设置侧栏；coarse 指针仍用底部 Sheet |

- 内容级 CSS 媒体查询只允许：
  - compact：`@media (max-width: 599.98px)`
  - medium：`@media (min-width: 600px) and (max-width: 839.98px)`
  - expanded：`@media (min-width: 840px)`
  - 触控：`@media (pointer: coarse), (pointer: none)`（与宽度无关）。
- `pointer: coarse` 在任何窗口类都必须使用 48px 命中区；Dock 的出现条件是 **“宽度 < 840 或触控”**；fine 指针 + expanded 才允许阅读器内联宽工具栏。这条替换现有 `@media (max-width: 799px), (pointer: coarse)` 和 `@media (min-width: 800px) and (pointer: fine)`，即 **799→839 / 800→840**。
- 阅读分栏仍从 600 开始（`src/reading/readerLayout.mjs` 的 `READER_MIN_WIDTH = 600` 保持）；分栏宽度规则沿用 `docs/foldable-reader.md`（600–767 列表 36%、248–276px；≥768 列表 clamp(18rem, 30%, 21rem)、给正文留 ≥350px），本规范不改 pane 宽度。
- **`auto` 列表样式解析**（P3 新增，默认值）：
  - compact → `cards`；medium / expanded → `lines`。
  - 用户手动选 `lines`：所有窗口都是 lines。用户手动选 `cards`：仅 compact 生效；medium/expanded 仍按 lines 渲染（`data-list-style` 必须写入解析后的值）。卡片样式是 compact 的可选项，不是 expanded 的默认。
  - `ArticleList.jsx` / `BoardPage.jsx` 的 `data-list-style` 依据窗口类解析，不再只看全局设置；`Appearance.jsx` 增加“自动”选项。
- 窄容器微调（原 335/360/379/620/640/649）改为组件容器查询；不得为了塞下而把命中区降到 48 以下。原 JS 断点：
  - `READER_MIN_WIDTH = 600` 保留；
  - `use-mobile.jsx` 的 `MEDIUM_BREAKPOINT = 768` 删除，按窗口类（`expanded ≥ 840`）判断 Sheet/rail；
  - `SMALL_BREAKPOINT = 640` 删除，用 compact（600）；
  - 侧栏抽屉的 `MOBILE_BREAKPOINT = 1024` 是导航外壳的结构性断点，**唯一保留的例外**：集中为一个命名常量，不得在 CSS 里复制 1024px 媒体查询，也不作为内容级 token。
- 建议 P1 建立 `src/design/window.mjs`（或等价模块）导出 `WINDOW_MEDIUM_MIN = 600`、`WINDOW_EXPANDED_MIN = 840`，CSS 常量和 JS `matchMedia` 共用这两个数字；P0-B 不要求现在创建文件。

### 2.9 动效

直接复用现有 spring token（`tokens.css` 与 `src/design/spring.mjs` 为同一源）：

| token | 值 | 用途 |
|---|---|---|
| `--ds-ease-spatial` / `--ds-dur-spatial` | spatial 弹簧（460ms） | 分段指示器、开关滑块、页面折叠、Dock 收放、空状态入场 |
| `--ds-ease-effects` / `--ds-dur-effects` | effects 弹簧（380ms） | 透明度/颜色、菜单入场、Toast、标题折叠 |
| `--ds-ease-press-in` / `--ds-dur-press-in` | 240ms | 按下开始（scale / state layer 入场） |
| `--ds-ease-press-release` / `--ds-dur-press-release` | 510ms | 按下释放、按压缩放回弹 |
| `--ds-ease-page` / `--ds-dur-page` | 480ms | 页面切换（滑入 + 淡入） |
| `--ds-ease-sheet` / `--ds-dur-sheet` | 440ms | Sheet 入场 |
| `--ds-ease-dialog` / `--ds-dur-dialog` | 380ms | Dialog 入场 |
| `--ds-ease-exit` / `--ds-dur-exit` | 220ms | Sheet / Dialog / 菜单退出 |
| `--ds-dur-scrim` | 220ms | 遮罩淡入淡出 |
| `--ds-stagger-step` / `--ds-stagger-rise` | 26ms / 8px | 列表首屏 8 项入场 |
| `--ds-press-scale` / `--ds-press-scale-row` | 0.965 / 0.985 | 控件按下缩小（见下） |

规则：

- **禁止写死毫秒数、贝塞尔曲线**。所有 CSS 动效使用 `var(--ds-dur-*)` / `var(--ds-ease-*)`；JS 动效使用 `spring.mjs` 导出的 `spring.*` / `pressProps` / `pageVariants` / `staggerItem`，禁止在组件里新写时长。
- 优先对 `transform` / `opacity` / `color` / 背景色动画；除分段指示器外，几何属性（width/height/top/left）不参与过渡。分段指示器现有位移统一使用 spatial 弹簧，不得引入额外写死的时长；若必须保留其位移方式，在 P2 记录为该组件的已知例外。
- 按下反馈取 `tokens.css` 的 v2 语义：控件 `scale(var(--ds-press-scale))`，行/卡片 `state layer`（见 §3.10）。`glass-buttons.css` 现有的 `--nf-press-grow: 1.045` + `brightness` + 径向高光三重反馈由 P4 移除（与审核“每种状态只改一个维度”冲突，见 §5 偏差记录）。
- 全局落地：阅读页 push/pop（单栏）与分栏淡入、设置栏内容滑入与导航行过渡、收藏/未读/全部筛选淡入、Today 分组箭头与成员展开、看板视图切换、列表/看板页面进入过渡、菜单/气泡/Sheet/Dialog/Toast 均使用同一套 token；JS 驱动的分栏/筛选淡入使用 `spring.mjs` 的 `SPRINGS.page` / `SPRINGS.effects`，不写临时时长。
- 各组件动效归属：
  - 菜单/气泡：入场 `--ds-dur-effects` / `--ds-ease-effects`，退出 `--ds-dur-exit` / `--ds-ease-exit`；缩放 0.975→1。
  - Sheet：入场 sheet 弹簧；退出 exit tween；拖拽关闭时跟手，松手后按速度选择 spring 或 exit。
  - Dialog/Alert：入场 dialog 弹簧；退出 exit；`scale 0.94→1`（沿用 components.css）。
  - Toast：入场 effects；退出 exit。
  - 遮罩：scrim 220ms；`data-entering/exiting` 时保持 opacity 1 + 动画透明度，避免闪。
  - 列表：首屏最多 8 项，spatial 弹簧 + 26ms 步进 + 8px 上升；滚动中挂载的虚拟项不参与。
- `prefers-reduced-motion: reduce` 或 `html[data-reduce-motion="true"]`：所有 token 时长归零/1ms（保留遮罩的退出事件）、`--ds-press-scale*` 置 1、入场错峰关闭；保留 sheet/dialog 的可见性切换。
- 性能模式：`html[data-nf-perf="true"]` 下关闭按压缩放与玻璃；`prefers-reduced-motion` 优先。

### 2.10 状态模型

| 状态 | 唯一允许改变的维度 | 说明 |
|---|---|---|
| default | — | 基础材质 + 角色色 |
| hover（仅 `(hover: hover)`） | state layer 不透明度（背景叠加） | 只用于指针设备；触屏不应出现 hover |
| pressed — 控件 | `scale`（`--ds-press-scale` 或 `--ds-press-scale-row`） | 图标按钮、文字按钮、Chip、分段项、开关滑块、Dock 项；用 press 弹簧；**不改色、不变亮、不加高光** |
| pressed — 行/卡片/菜单项 | state layer（背景叠加） | 列表行、卡片、分组行、菜单项；只亮起叠加层，不缩放 |
| selected / active | 见各组件：底色、指示器或图标颜色，三选一；列表行用整行闪亮后恢复 | 不得同时叠加字重、边框、阴影、强调条等 |
| read | 仅标题颜色（`--ds-text-primary` → `--ds-text-secondary`） | 不改背景、不改字重、不改预览行 |
| unread | 仅未读点（8px accent 圆点） | 点只表示未读；没有点就是已读 |
| disabled | 仅 `opacity: var(--ds-disabled-opacity)`（0.38） | 不改前景色、不加灰度滤镜、不改变背景 |
| focus-visible | 2px accent outline（必要时负 offset 避免裁切） | 键盘可见；不能像现在那样在触控后全局隐藏焦点环 |

- 不允许同一组件用“底色 + 描边 + 字重”表达同一个选中态；也不允许把“已读”做成整行灰底。
- 状态层颜色统一 `--ds-state-layer`（light `rgb(0 0 0 / .06)`，dark `rgb(255 255 255 / .06)`）；hover 用 60% 不透明度，pressed 用 100%。
- `disabled` 必须设置 `aria-disabled` 或原生 `disabled`，并取消按压缩放。
- 触控目标：所有交互元素的命中区最小 48×48（`--ds-touch-min`），由宿主 `--tbx-touchTarget` 提供。视觉尺寸可以更小（例如 44×44 的玻璃圆按钮），但要用 `::before` / padding 补足 48×48，布局必须给每个目标留 48px 槽位，不能互相重叠。列表整行、设置整行都 ≥ 48 高。
- 高频操作位于下半屏：Dock、Sheet 底部动作、表单底部主按钮；顶栏只放低频动作。阅读页 compact 单栏把返回放到 Dock 左侧或右滑手势；expanded 分栏去掉关闭按钮，用列表点选 + 右滑返回。

---

## 3. 组件规格

> 以下“px”均为默认字号档位下的 CSS px；文本字号走 §2.3 的 rem token，用户放大时跟随。
> 除特别说明，所有组件默认材质为 flat；只有 §2.6 白名单里的浮动框架使用玻璃。

### 3.1 图标按钮

两种上下文：**chrome**（顶栏、Dock、图片工具条、浮动关闭）与 **content**（内容区内的图标操作）。

| 项 | 规格 |
|---|---|
| 命中区 | 48×48（`--ds-touch-min`） |
| 视觉圆/槽 | 44×44（`--ds-icon-button`）；玻璃圆用 ::before 内缩 2px 绘制 |
| 图标 | 20×20，线性图标 `stroke-width: 1.75`；不得用不同尺寸混排同一工具条 |
| 圆角 | `--ds-radius-full` |
| 内边距 | 槽 0；视觉圆内 12px（20 + 12×2 = 44） |
| 材质 | chrome：`chrome` 玻璃；content：透明底；不加阴影 |
| 顶栏容器 | 顶栏动作胶囊高 48、圆角 full、横向内边距 2px（组件级微调，不进入间距阶梯）；内含 48×48 槽的图标按钮，不把按钮缩到 40px |
| 内容区 | 48 命中 / 44 视觉，透明；表格、媒体工具条统一此规格 |

**状态**

- default：chrome 玻璃 / content 透明。
- hover（fine pointer）：state layer 叠加。
- pressed：`scale(var(--ds-press-scale))`（0.965），press 弹簧；不再变亮、不加高光、不改背景。
- selected（toggle 类，如收藏）：仅图标颜色改为 `--ds-accent`；不加底、不加描边。
- disabled：`opacity: var(--ds-disabled-opacity)`。
- focus-visible：2px accent outline。

> 现有实现注意：`ios27.css` 把顶栏按钮缩到 40、窄容器缩到 32/38，以及 Dock 的 44 回退，全部不满足 48 命中区，P2/P3 必须恢复命中区（视觉可保持 44/40，但不得缩小可点区域）。图标按钮不得用 `brightness()` / 高光 / 缩放三重按压反馈。

### 3.2 文字按钮（含填充变体）

| 变体 | 尺寸 | 内边距 | 字体 | 材质与颜色 |
|---|---|---|---|---|
| 行内文字按钮 | 视觉高 40，命中高 48 | `0 12px`（`--ds-space-sm`） | `--ds-text-footnote` 13 / 600 | 透明底，文字 `--ds-accent`；无圆角填充（圆角 full 便于命中区） |
| 次要（tonal）按钮 | 高 48 | `0 16px`（`--ds-space-md`） | `--ds-text-body` 15 / 600 | `--ds-accent-tonal` 底，`--ds-accent` 字；flat；圆角 full |
| 主要 CTA / 危险 CTA | 高 50（`--ds-primary-button`，宿主 `primaryButton = 50`，无 CSS 桥） | `0 20px`（`--ds-space-20`） | `--ds-text-headline` 17 / 600 | accent（危险用 `--danger`）填底，`--ds-on-accent` 字；flat；圆角 full；不加投影/玻璃 |

- 最小宽度 64px；文字不换行（除 Sheet 底部的多标签按钮）；按内容自适应。
- 行内文字按钮视觉高 40 时，用透明 padding / 伪元素把命中区补到 48，不改变行盒；相邻目标之间留 48 槽。
- 文字按钮不做胶囊玻璃；顶栏的动作一律用 §3.1 图标按钮。

**状态**：hover 仅 state layer；pressed 仅缩放 0.965（press 弹簧）；disabled 仅 `opacity: .38`；toggle 文字按钮的 selected 只改背景（`--ds-accent-tonal`），不改文字色/字重；focus-visible 2px outline。主/次/危险按钮的按压不叠加变暗或高光。

> 迁移要点：`glass-buttons.css` 目前把 `.button--primary/secondary/tertiary/danger` 画成玻璃（折射 + 白色 rim + 阴影），本规范要求改为上表的平面材质。`lens.js` 对 `.button...` 的 target 删除；`--nf-btn-glass` / `--nf-btn-rim` / `--nf-btn-inset` / `--nf-btn-drop` 全部退役。`.button--lg` 目前 components.css 是 52、ios27 是 50，统一为 50。

### 3.3 胶囊 / 标签（Chip）

**状态标签（非交互）**

| 项 | 规格 |
|---|---|
| 高度 | 24px（视觉） |
| 内边距 | `2px 10px`（10px 为 Chip 专属视觉内距，允许；不进入间距阶梯） |
| 圆角 | `--ds-radius-full` |
| 字体 | `--ds-text-caption` 11 / 500；gap 4px |
| 颜色 | 语义 tone 的 `bg/fg` 对（success/warning/danger/info/neutral） |
| 状态 | 只读，没有 hover / pressed / selected；不做玻璃 |

**可选中 Chip（筛选/标签）**

| 项 | 规格 |
|---|---|
| 视觉高 | 32px |
| 命中区 | 外层包 48px 高槽（上下各 8px 透明 padding），宽度随内容；不与其他目标重叠 |
| 内边距 | `0 12px` |
| 字体 | `--ds-text-footnote` 13 / 600 |
| 圆角 | `--ds-radius-full` |
| 默认 | 透明底，文字 `--ds-text-primary`（不加边框） |
| selected | **仅**背景改 `--ds-accent-tonal`；文字颜色与字重不变 |
| pressed | 仅缩放 0.965（控件）；hover 仅 state layer |
| disabled | 仅 opacity 0.38 |

- 用于过滤的来源/分类；列表头部的筛选胶囊是 §3.11 的分段控件，不得用 Chip 代替。
- 计数 Chip 用 `--ds-text-caption`、tabular-nums，不改变可点区域。

### 3.4 列表卡片与紧凑分组行

**样式解析**

- `articleListStyle = auto`（默认）：compact → cards；medium/expanded → lines。
- 手动 lines：全部 lines。手动 cards：只有 compact 生效；medium/expanded 仍渲染 lines。
- `data-list-style` 写入解析后的样式；`ArticleList` 与 `BoardPage` 共用同一解析函数（P3 新建）+ `useWindowClass`（§2.8）。

**A. 紧凑分组行（lines；medium / expanded 默认，审核指定）**

行/组尺寸：

| 项 | 规格 |
|---|---|
| 行内边距 | 纵向 **10px**（`--ds-row-pad-block`），横向 **16px**（`--ds-space-md`） |
| 行间 | **0 gap**；行与行之间只放 0.5px 发丝线（`--ds-hairline`），从 inline-start 16px 开始（与文字左边对齐）；首行上方、末行下方不加线 |
| 组（同一日/同一分组） | 一个白底卡片：`--ds-card`，flat，无阴影；组内首行上圆角、末行下圆角 `--ds-radius-lg`（20），中间行直角；overflow hidden |
| 日/分组头 | `--ds-text-footnote` 13 / 600，次要色；padding `12px 16px 8px`；在卡片外；组与组之间由头部自带节奏，不另加卡片 margin |
| 标题 | `--ds-text-body` 15 / **600**，行高 `--ds-leading-tight`；最多 **2 行**（`line-clamp: 2`） |
| 元信息 | `--ds-text-footnote` 13 / 400，行高 `--ds-leading-ui`；固定一行 |
| 缩略图 | 56×56px，圆角 `--ds-radius-sm`（10px），`object-fit: cover`；只在 `cardImageSize !== "none"` 时显示；位于文字列右侧（尾部），只与标题区并排 |
| 文本列 | 元信息行（整行宽）+ 标题；标题与缩略图间距 12px（`--ds-space-sm`）；无缩略图时标题占满 |
| preview / 大封面 | **lines 不渲染** preview 与全宽大封面；`textPreviewLines`、`cardImageSize: "large"` 只作用于 cards 样式 |
| 命中高度 | 行高随内容；整行可点；最小命中高度 ≥ 48（10 + 13×1.3 + 15×1.25 + 10 ≈ 56） |
| 未读点 | 8×8px accent 圆（`--ds-space-xs`），在元信息行最左 |
| 整行点击 | 打开文章；长按（contextmenu）保留现有操作菜单 |

元信息行的内部结构（必须一行、固定；不得被缩略图挤压）：

```
[未读点 8] [来源图标 16] [来源名 flex:1, min-width:0, 单行省略] [可选 阅读时间 13, 不换行] [时间 13, 不换行, tabular]
```

- 来源名过长用 `text-overflow: ellipsis`；时间为固定块 `flex: none`，绝不截断。
- 大字体（1.3×）或容器极窄、一行放不下时：时间整体换到下一行（`flex-basis: 100%`），**不能**截断时间、**不能**让缩略图进入元信息行。缩略图永远只在标题区内。
- 元信息与标题的 DOM 顺序：保持现有“元信息在上、标题在下”（结构改动最小）；CSS 用网格保证元信息占满整行，标题与缩略图在下一行并排。
- 行背景统一 `--ds-card`；已读、未读、选中都不改整行底色（见下）。

**行状态**

| 状态 | 维度 | 实现 |
|---|---|---|
| default（未读） | — | accent 未读点；标题 primary；卡片底色始终 `--ds-card` |
| read | **仅标题颜色** | 标题 primary → `--ds-text-secondary`；字重仍 600；预览/元信息不变；卡片底色不变 |
| selected / active | **无持久选中装饰** | 取消 accent 强调条/描边/底色；点击后整行以 `--ds-row-flash` 短暂提亮，并恢复 `--ds-card`；不改字重、未选中项或未读点 |
| pressed | **仅 state layer** | 触按整行时叠加 `--ds-state-layer`；不缩放 |
| hover（fine） | state layer | 同上，60% 层 |
| disabled | opacity .38 | 无其他改动 |

> 与现状的差异：现有 `--nf-read-surface` 让已读整行变灰蓝底，选中再混 accent 底，read 标题同时改字重 500；全部取消。卡片/行不再用底色区分状态。

**B. Cards（仅 compact 可选）**

| 项 | 规格 |
|---|---|
| 卡片内边距 | `12px 16px`（审核要求的统一值） |
| 卡片圆角 | `--ds-radius-lg`（20） |
| 卡片间距 | 8px（`--ds-space-xs`）；外边距 `0 16px` |
| 材质 | `--ds-card`，flat，无阴影、无玻璃 |
| 标题 | `--ds-text-headline` 17 / 600，最多 2 行（用户 `titleLines` 可调） |
| 预览 | `--ds-text-body` 15 / 400，行高 `--ds-leading-copy`，最多 `textPreviewLines` 行 |
| 元信息 | 同上：13px 单行结构，未读点在左，时间不截断 |
| 缩略图 | `small`：56×56（`--ds-radius-sm` 10），只与标题/预览区并排；`large`：全宽封面，圆角 `--ds-radius-md`（14），只在卡片样式显示 |
| 状态 | 与紧凑行相同（read 只改标题颜色；selected 整行闪亮后恢复；pressed 只加 state layer）；底色始终 `--ds-card` |

**顶部滚动指示条**

- 列表滚动到顶部时不再遮挡第一张卡片：指示条（“N ↑”）放进顶部安全区，或给列表顶部留出与指示条等高的占位；其所在区域不覆盖标题。样式沿用 chrome 玻璃（它属于浮动框架）。
- 滚动区底部为 Dock 预留：`padding-block-end: var(--ds-reader-dock-clearance)`（84px + safe-area）。

### 3.5 分组行（设置）

| 项 | 规格 |
|---|---|
| 组卡片 | 表面 `--ds-card`；圆角 `--ds-radius-lg`（20）；flat，无阴影；overflow hidden；组与组间距 24px（`--ds-space-lg`） |
| 行高 | 最小 52px（`--ds-row-min: 52px`）；整行可点，命中 ≥ 48 |
| 行内边距 | `10px 16px`（`--ds-row-pad-block` / `--ds-space-md`）；gap 12px |
| 标题 | `--ds-text-headline` 17 / 400，主色；最多 2 行 |
| 值/副标题 | 值：17 / 400，次要色；副标题/脚注：`--ds-text-footnote` 13 / 400，次要色，最多 2 行；不截断关键值 |
| 前导图标 | 30×30 圆角 `--ds-radius-xs`（6），图标 18；保持现有色调区分（accent/success/warning/danger/neutral/purple/pink/cyan 的 tone 映射） |
| 尾随 | chevron 16；开关见 §3.10；选择值文字用次要色 |
| 分隔线 | 行间 0.5px 发丝线，从 inline-start 58px 开始（16 + 30 + 12，与文字对齐）；最后一行之后无线 |
| 组标题 | `--ds-text-footnote` 13 / 500，次要色，`margin-bottom: 8px`；与行文字左对齐（16px） |
| 组脚注 | `--ds-text-footnote` 13 / 400，次要色；左右 16px |
| 材质 | flat；组内页（Sheet）用 `--ds-raised`（即 `var(--overlay)`）填底；玻璃 Sheet 内部的分组卡必须实心，不能透出后面内容 |

**状态**：pressed 仅 state layer（不缩放整行）；disabled opacity .38；开关的 on/off 只属于开关组件；导航行没有 selected。点击行跳转/开关行行为保持不变（不改语义）。

### 3.6 顶栏

**列表顶栏**

| 项 | 规格 |
|---|---|
| 高度 | 56px（`--ds-topbar`）+ 顶部安全区（`--ds-safe-top` = max(`env(safe-area-inset-top)`, `--toolbox-safe-area-top`, 0)）；单行 |
| 内边距 | `4px 16px`（`--ds-space-xxs` / `--ds-space-md`）；小屏不缩到 48 以下；放不下时筛选胶囊换到下一行 |
| 标题 | 折叠标题 `--ds-text-headline` 17 / 600；副标题/状态 `--ds-text-caption` 11 次要色；大标题块用 `--ds-text-large-title` 34 / 700；标题/副标题超过一行时允许顶栏增高，不压缩按钮、不裁切文字 |
| 左侧 | 侧栏/返回图标按钮（48 命中 / 44 视觉，chrome 玻璃圆） |
| 中间 | 标题 + 可选副标题，`min-width:0` 可省略；标题不与右侧按钮重叠 |
| 右侧 | 动作胶囊：高 48、圆角 full、chrome 玻璃，内含 48×48 图标按钮；最多 2 个常驻动作，其余进“更多” |
| 筛选 | 分段控件（§3.11）单独一行时为 48 高；与标题同行时不得压缩到 48 以下；chrome 玻璃胶囊变体允许 |
| 材质 | 顶栏本身无玻璃、无整条底色；用透明背景 + 顶部到底部的页面色渐隐（可保留现有 `::before` 渐变）。只有按钮/胶囊是玻璃 |
| 吸顶 | `position: sticky; z-index: var(--ds-z-sticky)`；滚动收起时底部 0.5px 发丝线出现（只做 opacity 过渡） |
| 同步状态 | 浮在顶栏下方；只有存在文字时渲染，空闲不占位，也不改变 `--list-header-h` 与列表 inset |

**阅读页顶栏**

- 高度 56 + 顶部安全区；内边距 `4px 16px`（compact）/ `4px 24px`（expanded，与正文列左边线对齐）；正文列 max-width 与阅读设置一致（默认 65ch）。**去掉 `margin-block-end: -60px` 及一切负 margin 叠层**，正文顶部不再被顶栏盖住。
- 左/右对齐正文列：顶栏内容的容器与 `.article-content` 使用同一 max-width / gutter，使来源、标题、正文左边缘对齐。
- 内容：来源胶囊（`--ds-text-footnote` 13 / 500，药丸形状/或纯文字，视 context；命中 48）+ 低频动作（朗读/AI 等由“更多”进入）；**compact 单栏的返回优先在 Dock 左侧或右滑手势**，顶栏可保留 48×48 关闭按钮但不得是唯一返回路径；**expanded 分栏去掉关闭按钮**（列表点选 + 右滑返回）。
- 阅读页垂直节奏（正文列）：文章标题 → 元信息 **12px**（`--ds-space-sm`）；元信息 → 正文 **24px**（`--ds-space-lg`）；标题行高 1.25；元信息 13px 次要色、带 tabular time。
- 媒体操作条：所有按钮统一为 §3.1 图标按钮；主操作靠左，次要操作收进“更多”；不得再出现蓝色填充 / 灰色 / 带字胶囊三种混排；图标 20px、命中 48。
- 正文底部：`padding-block-end: var(--ds-reader-dock-clearance)`（84px + safe-area），保证 Dock 不盖住正文最后一段/图片。

**状态**：顶栏只有按钮组件的状态和折叠发丝线的透明度变化；没有整条顶栏的玻璃/阴影状态。`z-index: var(--ds-z-sticky)`。

### 3.7 底部 Dock

| 项 | 规格 |
|---|---|
| 位置 | `position: fixed`；底部 `10px + env(safe-area-inset-bottom)`；左右 12px（`--ds-space-sm`）；`margin-inline: auto`；`max-width: 640px` |
| 高度 | 60px（`--ds-dock-height`）；圆角 `--ds-radius-full`（30px 视觉等效）；内边距 6px |
| 材质 | **chrome 玻璃**；`box-shadow: rim + shadow`；z-index `var(--ds-z-dock)` |
| 入口数 | **≤ 5**。阅读模式：阅读模式 / 收藏 / AI 摘要 / 朗读 / 更多（分享收进“更多”）。compact 若需要显式返回：第一格为“返回”，把“阅读模式”移入“更多”，仍 ≤5 |
| 单格 | 最小 48×48；flex:1 均分；min-width 0；垂直排列图标 20 + 标签 `--ds-text-caption` 11 / 500，gap 2px；标签单行省略 |
| 颜色 | 未选中：图标与标签统一 `--ds-text-secondary`；selected（收藏/朗读等 toggle）：**只改图标与标签颜色为 `--ds-accent`**；**取消“更多”单独蓝色** |
| pressed | 仅 `scale(var(--ds-press-scale))`（press 弹簧），不改颜色 |
| disabled | opacity .38 |
| 角标 | 见下；Dock 没有其他装饰性蓝点 |
| 显隐 | 向下滚动收起（transform/opacity，spatial/effects 弹簧），向上滚动/到顶/到底出现；收起时 `pointer-events: none` |
| 内容避让 | 阅读正文底部 padding = `--ds-reader-dock-clearance`（84px + safe-area）；Toast 出现时根据 Dock 是否存在上移（见 §3.12） |

**角标语义（全局统一，写入 P3 交付）**

- **未读点（dot）**：6px accent 实心圆，放在图标右上；只表示“该异步操作有**新结果/可回看**”（例如 AI 摘要已生成、朗读已准备好且用户尚未打开）。打开对应面板后清除；不是“功能存在”的装饰，也不是未读文章数。
- **计数（count）**：高度 ≥16px、圆角 full、accent 底、`--ds-text-caption` 11 / 600 白字、tabular；只用于未读文章数（侧栏/列表），0 时隐藏，>99 显示 `99+`。
- 其他场景不出现角标。Dock 的“更多”不使用角标；已有蓝点若没有对应异步结果，必须删除。

### 3.8 Sheet / Dialog

**表现规则**：compact / medium 窗口，或任何 `pointer: coarse` → 底部浮动 Sheet；expanded + fine 指针 → 居中 Dialog（替代现在 JS 的 `< 768` 判断）。

**底部浮动 Sheet**

| 项 | 规格 |
|---|---|
| 宽度/边距 | `width: calc(100% - 16px)`；左右 8px；底部 `8px + env(safe-area-inset-bottom)`；max-height `calc(var(--visual-viewport-height, 100dvh) - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))` |
| 圆角 | 四角 `--ds-radius-sheet`（34px） |
| 材质 | **menu 玻璃**（无 lens）；rim + `--ds-glass-menu-shadow`；z-index `var(--ds-z-modal)`；背后遮罩 `--ds-scrim` |
| 拖拽区 | 顶部 handle 区 20px 高；handle 36×4px、圆角 full、`--ds-text-tertiary` 60% 不透明度；标题行也支持下拉关闭 |
| 头部 | 最小高 56px；padding `4px 16px`（含 48px 命中关闭/返回）；标题 `--ds-text-headline` 17 / 600，单行省略或最多 2 行；关闭按钮 48 命中（图标按钮） |
| 内容 | padding 16px（`--ds-space-md`）；正文/说明 `--ds-text-body` 15 / 400、行高 `--ds-leading-copy`；表单字段圆角 `--ds-radius-md`；内部滚动 `overscroll-behavior: contain` |
| 底部动作 | padding `12px 16px calc(16px + env(safe-area-inset-bottom))`；主按钮 50px 高、通栏（或右对齐两按钮）；主/危险动作在底部（手指可达）；按钮为 flat 材质 |
| 内部卡片 | 实心 `--ds-raised`（不能透出玻璃后的内容）；不得在 Sheet 内再套一层玻璃卡 |
| 动效 | 入场 sheet 弹簧（--ds-dur-sheet）；退出 exit（220ms）；遮罩 scrim 220ms；拖拽跟手 |
| 降级 | reduced transparency / 性能模式：背景 `--ds-sheet-bg`，去模糊、去镜片；内容不变 |

**居中 Dialog（expanded + fine 指针）**

- 宽度 `min(100% - 48px, 560px)`；最大高度 `calc(100dvh - 64px)`；圆角 `--ds-radius-sheet`；padding 24px；标题 17/600、正文 15 / 1.45；底部右侧按钮（主操作最右）；材质同 menu 玻璃；z-index modal；居中，遮罩 scrim。

**状态**：组件级只有进入/退出；内部按钮、行、开关沿用各自状态；没有“选中 Sheet”的额外装饰。

### 3.9 菜单

| 项 | 规格 |
|---|---|
| 面板 | 圆角 `--ds-radius-lg`（20）；padding 4px（`--ds-space-xxs`）；最小宽度 `min(11rem, calc(100vw - 32px))`；最大宽度 `calc(100vw - 32px)`；`max-height` 随视口（菜单内部滚动） |
| 材质 | **menu 玻璃**；rim + shadow；无 lens；z-index `var(--ds-z-overlay)`（在 Sheet 内则随 Sheet 的层叠上下文） |
| 菜单项 | 最小高 **48px**（命中）；padding `8px 12px`（`--ds-space-xs` / `--ds-space-sm`）；圆角 `--ds-radius-md`（14）；gap 8px |
| 字体 | `--ds-text-body` 15 / 400；行高 `--ds-leading-copy`；最多 2 行自动换行 |
| 图标 | 18px；放在文字尾部（现有 `order: 2` + 自动左推）；选中项用对勾 |
| 分隔 | 0.5px 发丝线，左右缩进 12px；只在不相关功能组之间使用 |
| 状态 | default；hover/pressed = **仅 state layer**（不缩放菜单项）；selected/checked = **仅背景 `--ds-accent-tonal`**（不换文字色、不加描边）；disabled = opacity .38 |
| 动效 | 入场 effects 弹簧（缩放 0.975→1）；退出 exit tween；禁止直接出现（无动画只允许 reduced-motion） |
| 键盘 | role="menu"/menuitem，方向键 + Enter；焦点环 2px accent；关闭后焦点回到触发按钮 |
| 上下文菜单 | 长按遮罩 scrim 220ms，被按项 lift 圆角 `--ds-radius-lg`，菜单在下方；所有内容在 overlay 层（z 30）；不得写 9998/9999 |

### 3.10 开关（Switch）

| 项 | 规格 |
|---|---|
| 视觉轨道 | 64×28（现有 `--nf-switch-w/h` 保留为组件 token 或迁移为 `--ds-switch-w/h`）；圆角 full |
| 轨道颜色 | off `--ds-switch-off`；on `var(--success)`（light #34C759 / dark #30D158）；关闭态有 1px 内阴影（现有 `inset 0 1px 2px rgb(0 0 0 / .08)`） |
| 滑块 | 40×24（现有 knob 宽 40、thumb 高 24），圆角 full，白色；内缩 2px；白色投影 `0 3px 8px rgb(0 0 0 / .15), 0 1px 1px rgb(0 0 0 / .16), 0 0 0 0.5px rgb(0 0 0 / .04)` |
| 位移 | on 时 `translateX(calc(64px - 40px - 4px))` = 20px（用 translate，不用 left/margin） |
| 命中区 | **64×48**：视觉 28 高居中，上下各 10px 透明命中 padding；放在分组行内时整行 ≥ 48 |
| 字体/标签 | 开关本身无文字；标签在所属行（17 / 400） |

**状态**

- off → on：轨道颜色变绿 + 滑块位移（结构语义，不算额外装饰）；不改尺寸、不加边框。
- pressed：独立开关时滑块缩放（`scale(var(--ds-press-scale))`，press 弹簧，**不改颜色/不加玻璃**）；位于分组行内时由行承担 pressed state layer，开关不叠加缩放。
- disabled：仅 opacity .38；无其他改动。
- focus-visible：轨道外 2px accent outline，offset 2。

- 触控点击整个 64×48 区域即可切换；不要求一定要点到 28px 轨道。`aria-checked`/role=switch 保持。
- 当前 `glass-buttons.css` 的“按压时滑块变玻璃/变亮/放大 1.18×1.12”属于多维度叠加，P4 删除。

### 3.11 分段控件（含筛选胶囊）

| 项 | 规格 |
|---|---|
| 外框 | 高 **48px**（命中 + 整体高度）；padding 4px（`--ds-space-xxs`）；圆角 `--ds-radius-full`；背景 `var(--ds-field)`（`--field-background`） |
| 指示器 | 高 40px；内缩 4px；圆角 full；背景 **`var(--segment)`**（light `#FFFFFF` / dark `rgb(255 255 255 / .18)`）；`box-shadow: 0 1px 3px rgb(0 0 0 / .10)` |
| 分段 | 最小高 48px（按钮自身撑满外框，含 4px 上下透明 padding）；内边距 `4px 12px`；文字 `--ds-text-footnote` 13 / 600，行高 `--ds-leading-ui`；无图标；计数在文字下方时 `--ds-text-caption` 11 / 500，line-height 1.1，margin-top 1px |
| 宽度 | `fit-content`，最大 100%；在列表头横向撑满时等分（`flex: 1 1 0`）；过窄时文本可省略，外容器可横向滚动，不缩小高度 |
| 变体 | 内容区/Sheet 内：外框 `--ds-field`；列表头浮动场景：外框可用 **chrome 玻璃胶囊**（允许的浮动框架），指示器仍是 `var(--segment)` |
| 筛选胶囊 | 与分段控件同一套尺寸；字号 13/600；计数可选；不得再用 30–36px 高按钮 + 44px 玻璃容器 |
| 状态 | default；hover 仅 state layer；**pressed 仅缩放 0.965**（未选中段；选中段不缩放不加光）；**selected 仅背景指示器**——文字颜色、字重、计数颜色一律不变；disabled opacity .38 |
| 动效 | 指示器位移用 spatial 弹簧（460ms）；指示器不能用几何属性硬跳 |

- 当前实现把选中 tab 文字改成 accent、计数改 accent、按压放大 1.04、指示器发亮；全部按上述规则收敛为“指示器 + 按下缩放”两个独立维度。
- 现有 `--nf-seg-pill` → 删除，统一用 `var(--segment)`。

### 3.12 Toast（补充，属于玻璃框架）

- 材质：menu 玻璃；圆角 `--ds-radius-full`；padding `12px 16px`；max-width `min(480px, 100vw - 32px)`；z-index `var(--ds-z-toast)`；不折射。
- 字体：标题 `--ds-text-footnote` 13 / 600，描述 13 / 400 次要色；图标 18。
- 位置：默认底部 `16px + safe-area`；Dock 显示时上移到 `calc(var(--ds-dock-height) + 10px + env(safe-area-inset-bottom) + 12px)`；标题过滤浮动提示同类。
- 动效：入场 effects，退出 exit；不抢焦点（`pointer-events: none` 除非有操作）。
- 不用 Toast 来承载需要用户立即处理的操作或重要错误（那些用 Banner/Sheet）。

---

## 4. 架构与迁移对照表（现值 → 规范值）

> 迁移顺序见 §7 的 P1–P4 清单。P1 只迁位置、不改视觉，所以本表里“改视觉”的条目在 P2/P3 才执行；P1 需保留旧别名让基线与 `glass-lens.test` 暂时通过（P4 再更新测试）。**颜色、字号、圆角、z-index、动效时长的字面量只允许存在于 `tokens.css`；组件几何按 §2.2 使用组件 token / 局部常量。**

### 4.1 Token / 尺度

| 现值（示例） | 规范值 | 备注 |
|---|---|---|
| `--ds-row-min: 44px` | `--ds-row-min: 52px` | 设置行；所有命中区另由 `--ds-touch-min`（`--tbx-touchTarget`）保证 48 |
| `--ds-topbar: 48px`；列表头 `min-height: 60px`（ios27）；toolbar 按钮 40/44 | `--ds-topbar: 56px`；顶栏动作 48 命中 | `ios27.css` 的 60px header / 40、32、38 缩小规则删除 |
| `--ds-radius-card`（`--tbx-card` 26） | `--ds-radius-lg`（20） | --ds-radius-card 仅保留为兼容别名 |
| `--ds-radius-control` / row（`--tbx-control` 12） | `--ds-radius-md`（14） | 字段用 md；行本身无圆角 |
| `--ds-radius-small`（`--tbx-badge` 8） | `--ds-radius-xs`（6，图标）/ `--ds-radius-sm`（10，图片） | 30px 图标底取 6 |
| 22px（cards 列表卡） | `--ds-radius-lg`（20） | 审核原例 |
| 26px（`--nf-card-radius`，分组卡） | `--ds-radius-lg`（20） | |
| 38px（`.nextflux-floating-sheet`） | `--ds-radius-sheet`（`var(--tbx-sheet)` 34） | 所有角 34（现有 38） |
| 34px（对话框/抽屉、`--ds-radius-sheet`） | `var(--tbx-sheet)`（34） | 保留 |
| 16px 正文图片 / 14px 图片 | `--ds-radius-md`（14） | 缩略图 56 用 sm 10 |
| 14px 字段 / 菜单项 / 更多格 | `--ds-radius-md`（14） | — |
| 8px 图标底 / 7、11、13px 等零散圆角 | `--ds-radius-xs`（6）或 `--ds-radius-md`（14） | 7/11/13 不得保留 |
| 999px | `--ds-radius-full`（也等于 `--tbx-button`） | 旧 `--ds-radius-button` 别名 |
| 间距字面量 6/10/13/14/15/18 | `--ds-space-xxs/xs/sm/md/lg/20/xl` 中最近值 | 行内纵向 10px 仅 `--ds-row-pad-block` |
| 行内边距 13/16/14、16/16、14/16/15 | 紧凑行 `10/16`；cards `12/16` | 审核指定 |
| 卡片间距 10px / lines 的 day-end 12px 间距 | cards 8px；lines 行间 0 gap（day 头承担节奏） | 不允许组件自定 gap |
| 断点 799/800 | 839/840 | `@media` 末界用 839.98 避免重叠 |
| 断点 335/360/379/620/640/649 | 删除；compact 600 + 容器查询 | 不新增视口断点 |
| JS `MEDIUM_BREAKPOINT 768` | `WINDOW_EXPANDED_MIN = 840` | Sheet/Dialog、设置 rail 判断 |
| JS `SMALL_BREAKPOINT 640` | 删除，用 compact（<600） | |
| JS `MOBILE_BREAKPOINT 1024` | 保留为侧栏结构常量（不在 CSS 复制） | 唯一例外 |
| `z-index: 44/45`（朗读条/Dock） | `var(--ds-z-dock)`（20） | |
| `z-index: 30`（对话框关闭按钮） | `var(--ds-z-overlay)`（30） | 局部层叠上下文内 |
| `z-index: 9998`（长按菜单 scrim/lift） | `var(--ds-z-overlay)`（30） | |
| `z-index: 9999`（标题过滤提示） | `var(--ds-z-toast)`（50） | |
| `z-index: 60/49/19`（转场遮罩/连续层/侧阴影） | `--ds-z-modal` 40 / `--ds-z-overlay` 30 / `--ds-z-sticky` 10 | |
| `z-index: 1/2/3/-1`（组件内部） | 保留在 `isolation: isolate` 局部 | 不作为应用层 |
| 硬编码时长 80/120/130/150/160/200/210/240/290/520ms | `--ds-dur-*` / `--ds-ease-*` 对应的 token | 见 §7 P4 映射；禁止新写毫秒 |
| `--nf-lens`（lens.js 写入） | `--ds-lens` | 只用于 chrome；menu 不用 |
| `--nf-glass` / `--nf-glass-rim` / `--nf-glass-inset` / `--nf-glass-drop` / `--nf-glass-filter` | `--ds-glass-chrome-bg` / `-rim` / `-shadow` / `-filter` | 删除 `--nf-glass-rim-soft` |
| `--nf-menu` / `--nf-menu-shadow` / `--nf-menu-inset` / `--nf-menu-drop` | `--ds-glass-menu-bg` / `-rim` / `-shadow` / `-filter` | |
| `--nf-glass-rim-soft` | 无独立 token；用 chrome rim | 关闭圆按钮共用 |
| `--nf-sheet-bg` | `--ds-sheet-bg` | 仅降级/内容底色 |
| `--nf-safe-top` | `--ds-safe-top`（`max(env(safe-area-inset-top), var(--toolbox-safe-area-top))`） | `--toolbox-safe-area-top` 由宿主 `HostCapabilityScreens.kt` 注入，不是 `--tbx-*` 变量 |
| `--nf-sheet-card` | `--ds-raised`（`var(--overlay)`） | Sheet 内实心卡 |
| `--nf-seg-pill` | `var(--segment)` | 分段指示器 |
| `--nf-star` | `--ds-star` | |
| `--nf-btn-glass` / `--nf-btn-rim` / `--nf-btn-inset` / `--nf-btn-drop` / `--nf-btn-sheen` | 删除 | 内容按钮改 flat；chrome 图标按钮用 chrome tier |
| `--nf-read-title` / `--nf-read-meta` / `--nf-read-surface` / `--nf-selected-meta` | 删除 | 已读只改标题颜色，选中用整行闪亮动画 |

### 4.2 排版

| 现值 | 规范值 |
|---|---|
| `.ds-large-title` 24（`--ds-text-large-title` 1.5rem） | `--ds-text-large-title` 2.125rem（34）/ 700（宿主 `screenTitle` 34） |
| `.ds-title` 18 / 600 | `--ds-text-title` 1.25rem（20）/ 600 |
| `.ds-headline` 15 / 600 | `--ds-text-body` 15（保留 600 于需要处）；新的 `--ds-text-headline` = 17 |
| `.ds-text-body` 15 | `--ds-text-body` 15 |
| `.ds-subhead` 13 | `--ds-text-footnote` 13（`--ds-text-subhead` 弃用） |
| `.ds-section-header` / `--ds-text-section` 12 / 500 | `--ds-text-footnote` 13 / 500（删除 12 与 14） |
| `.ds-caption` 11 | `--ds-text-caption` 11 |
| `.875rem`（14px，约 15 处） | `--ds-text-footnote` 13（标签/元信息）或 `--ds-text-body` 15（正文） |
| `.ds-text-collapsed-title` 17 | `--ds-text-headline` 17 |
| 列表 cards 标题 1.0625rem / 600（17） | `--ds-text-headline` 17 / 600（cards） |
| 紧凑分组行标题（现随 cards 17/600） | `--ds-text-body` 15 / 600，最多 2 行 |
| 设置行标题 1.0625rem（17） | `--ds-text-headline` 17 / 400 |
| 设置行/分组大标题 2.125rem（34） | `--ds-text-large-title` 34 / 700（不变） |
| Dock 标签 10px | `--ds-text-caption` 11 / 500 |
| 阅读时间/元信息 12px | `--ds-text-footnote` 13 |
| 阅读正文默认 16px（用户可调 14–24） | 保持 16px；不套 15px UI 阶梯；用户设置优先 |
| 行高 1.32 / 1.38 / 1.42 / 1.43 / 1.5 / 1.55 等 | `--ds-leading-tight` 1.25 / `--ds-leading-ui` 1.3 / `--ds-leading-copy` 1.45 / 阅读 1.8 / 阅读标题 1.35 |
| 字重 450 / 550 / 650 / 680 / 740 / 750 | 400 / 500 / 600 / 700（按 §2.3 取整） |
| `--nf-list-scale` / `--nf-feed-scale` 乘数 | 保留，作为用户字号设置乘在 token 上；P1 换 `--ds-*` 命名 |
| 当前阅读 h1–h6 font-weight 650 | 600（`--ds-weight-semibold`） |

### 4.3 组件专项

| 现值 | 规范值 |
|---|---|
| 顶栏 `min-block-size: 60px; padding: 8px 16px`（ios27） | 高 56（`--ds-topbar`）+ safe；padding `4px 16px`；48 命中 |
| 顶栏 toolbar 按钮 40 / 关闭 44 / Dock 44（narrow） | 48×48 命中；44 视觉可以保留但用透明 padding 补足 |
| 筛选 tabs 36px / 分段外框 44px / 选中 30px | 分段总高 48；指示器 40；tab 命中 48 |
| 顶栏 tabs 字体 13 / 600、选中文字 accent、计数 accent | 字体保持 13/600；选中只改指示器，文字/计数颜色不变 |
| `.reader-dock` 60 高、6 个动作；小屏 44 | 60 高、≤5 个动作；48 命中；颜色统一；返回进 Dock 或右滑 |
| Dock z 45 / speech 44 | 都归 `--ds-z-dock`（20） |
| `.reader-dock` 背景 `--ds-raised` + 实心阴影（reader.css 旧版） | chrome 玻璃（ios27 现有目标），rim/shadow 用 token |
| 下一首朗读条 z 44、inset 12；Dock 上方 | → dock 层 20；使用 chrome 玻璃；位置按 Dock 上方留白 |
| 列表行 padding 13/16/14（lines）；行间 day-end 12px | 10/16；行间 0 gap + 发丝线；day 头 12/16/8 |
| 列表行/卡片 read 灰蓝底 + 标题 500 + 元信息变灰 | read 只改标题颜色；weight 保持 600；底色始终 `--ds-card` |
| 列表 selected 混 accent 底色 + 标题变色 | 无持久选中装饰；点击整行闪亮后恢复 |
| 列表卡片 22px 圆角、padding 14/16/15、gap 10 | 20 圆角、padding 12/16、gap 8 |
| 列表 meta 行被缩略图挤压，时间掉第二行；无缩略图又单行 | 元信息固定整行，thumbnail 只在标题区，时间不截断、窄时整行换行 |
| 缩略图 56/??、圆角 16/14 | 56×56、圆角 10（`--ds-radius-sm`） |
| 阅读页顶栏 margin-block-end:-60px；三左缘不齐 | 去掉负 margin；顶栏与正文列共用 max-width / gutter；顶栏高 56 |
| 阅读标题 36px 特粗 ≈ 25.6 默认 | `--ds-text-reader-title` 26 档（1.6× 计算）；默认 25.6≈26；标题→元信息 12、元信息→正文 24 |
| 正文段落同时缩进 2em + 段间距 | 默认只段间距 1.08em；缩进为可选设置 |
| 视频操作条三种样式 | 统一 §3.1 图标按钮；主操左，次要进更多 |
| 设置行 52 高、padding 10/16、标题 17、发丝线 58 | 保留 52 / 10/16 / 17；发丝线 inset 58；图标底 30 圆角 6 |
| 分组卡 26 圆角 | 20（`--ds-radius-lg`） |
| Sheet 38 圆角、边距 8、padding 各种 | 34 圆角、边距 8、padding 16、菜单玻璃、底部动作 50 高 |
| 菜单项最小 44px、面板 22/26 圆角 | 48px 命中、面板 20、项 14、padding 4/`8 12` |
| 长按菜单 z 9998 / 标题过滤 Toast z 9999 | overlay / toast |
| 开关轨道 64×28、thumb 40×24（保留） | 保留；命中 64×48；按下不再玻璃化/放大 1.18 |
| 开关 on `#34C759` / dark `#30D158` | `var(--success)`（值相同）；off 用 `--ds-switch-off` |
| `.nf-action` 最小 44 高、padding 9/12、13/600 | 48 命中 / 视觉 40、padding 0/12、13/600；按下只缩放 |
| 主按钮 `.button--lg` 52 / 50 两处不一致 | 50（宿主 `primaryButton` 50，本地 token） |
| 主/次/危险按钮玻璃 + 折射 + rim + 阴影 | **flat**：主 50 高 accent 填充；次 48 高 tonal；危险用 danger；无 blur/lens |
| 顶栏/阅读关闭圆按钮视觉 44，保留 | 48 命中 / 44 视觉；chrome 玻璃圆（rim 统一） |
| 侧栏行最小 44（`sidebar-row`） | 48（命中）；设置/菜单行同理 |
| 订阅/分类列表卡片 read 整行灰蓝 | 同列表统一：只改标题颜色；点击整行闪亮后恢复，无持久选中装饰 |
| 登录卡 `.nf-auth-card` 34px 圆角 | 内容卡用 `--ds-radius-lg`（20）；Sheet / Dialog 才用 34（登录卡不是面板） |
| AI 摘要浮动面板 24px 圆角 | 归 Sheet 类：`--ds-radius-sheet`（34）+ menu 玻璃；内部文字按玻璃对比度校验（浮动结果面板是 Sheet 类框架，不是 chrome 控件） |

---

## 5. 与审核骨架的偏差记录

| 项 | 骨架建议 | 本规范取法 | 原因 |
|---|---|---|---|
| 间距 20 | 4/8/12/16/20/24/32 | 新增 `--ds-space-20: 20px`；其余保持宿主名 `--tbx-sm/md/lg`（12/16/24） | 宿主命名没有 20 的 CSS 桥；不重排 sm/md/lg 以免破坏 `--tbx-*` 映射和 86 处现有引用。宿主 Compose `twoHalf = 20.dp` 已在 §2.1 声明。 |
| 紧凑行 10px | 行内边距 10/16 | 保留 10，作为组件 token `--ds-row-pad-block` | 审核明确给出的行规格，不进入通用间距阶梯。 |
| 圆角 sheet 28 | 28 | **34**（`var(--tbx-sheet)`） | 宿主 sheet/dialog 为 34、当前浮动 Sheet 38/对话框 34；保证与原生 UI 一致。 |
| 圆角 card 20 对宿主 26 | 20 | **20**；宿主 26 保留为兼容别名 | 审核要求降低气泡感、`22px → --ds-radius-lg` 示例；`--tbx-card` 只用于旧别名，新组件不用。 |
| 正文行高 1.75 | 1.75 | **1.8 默认**（用户设置 1.2–2.5） | 现有 `settingsStore.lineHeight` 默认 1.8；不应借规范改用户默认阅读体验。UI 文案行高新增 `--ds-leading-copy: 1.45`。 |
| 字体 7 级 | 11/13/15/17/20/26–28/34 | 同；另声明阅读正文 16 默认（用户可调） | 阅读正文属于内容排印，沿用现有默认 16 并使用用户设置；不是 UI 字号。 |
| 字重 4 档 | 400/500/600/700 | 同；650→600、550→500 等 | 不依赖系统字体的中间字重。 |
| 行高 | UI 1.3 / 正文 1.75 / 标题 1.25 | UI 1.3、标题 1.25、多行 UI 1.45、阅读正文 1.8、阅读标题 1.35 | 多行文案、阅读正文、阅读标题各自需要明确值。 |
| 按下反馈 | 未指定维度，仅要求一个维度 | 控件 = scale 0.965；行/卡片/菜单项 = state layer | 分别沿用现有 `--ds-press-scale` 与 `.ds-state` / 行高亮语义，避免玻璃按钮三重按压反馈；见 §3.10。 |
| 已读 | 审核文本建议“颜色和字重” | **只改颜色**，不改字重、不改底色 | 遵守“每个状态只改一个视觉维度”。 |
| 选中 | 用户否决 accent 描边/色条 | **无持久选中装饰**；点击整行以 `--ds-row-flash` 提亮后恢复 | 用户确认 iOS 没有强调条。 |
| 菜单/分段选中 | 现有实现常把文字改 accent | 选中只改指示器/选中项背景；不叠加文字色或强调条 | 同上。 |
| 玻璃 | 仅浮动框架 | 白名单见 §2.6；内容按钮改 flat | 审核第六节确认决策。 |
| 玻璃 tint / blur | 未给精确值 | chrome 沿用 NextFlux 现有值；menu blur 统一为 24px/180%，Sheet 30px/190% → 24px/180% | 两级收敛；宿主 `glassTint`/`menuFill` 没有现有 CSS 桥，不能直接绑 `--tbx-*`（§2.1）。如需与宿主调色板完全一致，P1 可增加 `var(--tbx-overlay)` 等生成 key 并重新生成，但会改变 tint（0.66 vs 0.84），需评审；v1 不采用。 |
| 列表 cards 标题 17、紧凑行 15 | 骨架未写 | compact cards 用 headline 17；lines 紧凑行用 body 15 / 600 | 审核紧凑行规格明确写 15/600；卡片保留 17 的信息层级。 |
| lines 中的 preview / 大封面 | 未写 | lines 不显示；cards 显示 | 紧凑行只保留标题/元信息/56 缩略图，避免一行高度失控；用户设置只作用于 cards。 |
| 触控 48 | ≥48 | 所有交互命中区 ≥48；视觉允许 44/40，布局给 48 槽 | 宿主 `--tbx-touchTarget` = 48；当前多处 40/32 不合规。 |
| 分栏 600–839 的列表默认 | 骨架只点名 expanded 默认 lines | medium（600–839）也按分栏默认 lines；compact 默认 cards | 既有阅读分栏从 600 开始（`READER_MIN_WIDTH`），分栏窄栏更不适合气泡卡片；与“分栏默认紧凑列表”一致，且 expanded 仍满足硬性要求。 |
| 断点 1024 | 未列 | 保留为导航外壳结构常量 | 840 宽时侧栏常驻会压缩双栏；这是页面外壳而非内容设计 token。 |

---

## 6. P0-A 截图基线应验证什么

P0-A 由并行任务完成，使用 `test/browser` 的 fixtures 假数据、`toHaveScreenshot`，不改样式。基线文件应为新页面/新样式提供**可比对的现状**，而不是“规范合规证明”。预期至少覆盖：

| 维度 | 取值 |
|---|---|
| 窗口 | compact `390×844`、medium `700×900`、expanded `1300×900`（分栏） |
| 明暗 | light / dark 各一份 |
| 页面（每尺寸×明暗） | 登录；Today 列表（cards 与 lines 两种样式）；分类列表；阅读页（含内联图片、视频、长链接）；设置各分页；侧栏；Board；长按菜单；Sheet |

截图应验证：

1. **页面/状态真的被渲染**：假数据登录态、卡片/紧凑行、阅读正文（图片/视频/长链接）、设置子页、Board、侧栏、长按菜单和 Sheet 都能在三种宽度下稳定产出截图，不因懒加载、视口高度或随机时间导致不稳定；长按菜单/Sheet 用 fixture 触发而非人工操作。
2. **现有关键问题被记录**：expanded 列表的现有默认样式、元信息行与缩略图的拥挤、已读整行灰底、阅读页顶栏未对齐与负 margin、Dock 颜色/角标、Sheet/菜单/顶栏的旧圆角与玻璃按钮、不同字号/行高；以便 P1 证明“无差异”，P2/P3 用同一组图对比“按规范收敛”的差异。
3. **尺寸/主题覆盖**：三种窗口类完整覆盖，light/dark 不混；截图高度覆盖滚动内容（完整页或明确的滚动段），并包含 safe-area / 底部 Dock 对正文的遮挡情况。
4. **固定现有默认**：当前 `articleListStyle` 默认 lines（P3 改为 auto 之前），P0-A 的 cards 需通过 fixture/设置显示；`VISUAL_BASELINE.md` 记录页面清单、尺寸、主题、fixture 设置和运行方式。
5. **不验证交互状态**：hover / pressed / focus-visible / disabled 和 48px 命中区不能靠静态截图完整验证，P0-A 只记录可见静态样式；交互与状态由 P2/P4 的组件测试/人工截图复核。

P1 应对这组基线做**零视觉变化**验证（允许 threshold 内差异）；P2/P3 的改动必须有修改后的基线 diff 与说明，P4 重新生成最终基线。

---

## 7. P1–P4 执行规则清单

### P1 — CSS 基础设施（不改视觉）

- [ ] `tokens.css` 成为唯一变量源：合入 §2 的新增 token（间距 20、7 级字阶、字重、行高、圆角阶梯、`--ds-sheet-bg`、`--ds-star`、`--ds-switch-off`、`--ds-shadow-*`、两级玻璃、`--ds-z-*`、`--ds-topbar` / `--ds-row-min` / `--ds-primary-button` / `--ds-icon-button` / `--ds-dock-height` / `--ds-row-pad-block` / `--ds-reader-dock-clearance` / `--ds-disabled-opacity` / `--ds-safe-top` 等）。冲突的旧值（如 large-title 24）**P1 不直接改值**：保留旧别名或先不改，等 P2/P3 切组件时改，避免破坏“无视觉变化”。
- [ ] `--nf-*` 只保留指向 `--ds-*` 的私有别名（或删除），不得再有独立取值；`--nf-glass*` / `--nf-menu*` / `--nf-btn-*` / `--nf-read-*` 按 §4 映射到 chrome/menu 或删除。
- [ ] `index.css` 用 `@layer reset, tokens, vendor(heroui), base, components, views, themes, utilities` 固定层叠顺序；移除 ios27“最后加载、最终决定权”的定位；按组件拆分合并 `ios27` / `glass-buttons` / `lens-host` / `panel-glass` / `performance`，先只迁位置。
- [ ] stylelint 守门：`tokens.css` 之外禁止字面量的 `font-size`、`border-radius`、`z-index`、颜色、`transition-duration`；新增 `!important` 需白名单；`transition-duration` 只能用 `--ds-dur-*`。
- [ ] `lens.js`：`--nf-lens` → `--ds-lens`；TARGETS 收敛为 chrome 白名单；内容按钮/卡片/菜单/Sheet/Toast/正文不是 target。
- [ ] 新增 `test/design-audit.test.mjs`：同一个类在 >1 个 CSS 文件定义即失败（过渡期白名单）；检查 `tokens.css` 外无上述字面量。
- [ ] 触控审计（测试或静态）：所有交互控件命中区 ≥48；不允许 32/38/40/44 的命中回退（视觉可以小，但命中区要靠 padding/伪元素补足并占 48 槽）。
- [ ] 跑 P0-A：视觉差异 ≤ 允许阈值；原有单测通过（`glass-lens` 等在 P1 仍按旧实现通过，P4 再按新规范更新）。
- [ ] 不新增任何 `--tbx-*` 名字（见 §2.1）；不把宿主颜色 key 直接接进组件。

### P2 — 组件收敛（一组件一文件）

- [ ] 目录 `src/design/components/<name>.css`；该组件的样式只在这一个文件定义；删除其他文件中的重复规则。组件名建议：`icon-button`、`text-button`、`chip`、`list`、`grouped-row`、`topbar`、`dock`、`sheet`、`menu`、`switch`、`segmented`、`toast`。
- [ ] 严格按 §3 规格实现尺寸、内边距、状态；状态遵守 §3.10 的单维度。
- [ ] 除规范明确要求外不改 JSX；若需改（如元信息/标题的栅格、Dock ≤5 的列表、关闭按钮位置），在提交说明中列出原因并保持组件 props/语义。
- [ ] 顶栏/关闭/Dock 命中区恢复到 48；Dock 尺寸和玻璃用 chrome tier；内容按钮改 flat 后删除玻璃与 lens target。
- [ ] 菜单/Sheet/Toast 用 menu tier；Sheet 内卡片实心；关闭圆按钮用 chrome tier（无 `rim-soft`）。
- [ ] 每组件提交前后截图：390×844 / 700×900 / 1300×900 × light/dark；更新 `VISUAL_BASELINE.md` 的变更说明。P2 可以有意产生规范要求的视觉差异，但不能引入未列入规范的变化。
- [ ] 不新增 `!important`；不通过提高选择器权重与旧规则共存。

### P3 — 页面布局

- [ ] 列表：`articleListStyle = auto` 设为默认；`ArticleList.jsx` / `BoardPage.jsx` 的 `data-list-style` 按窗口类解析；Appearance 增加“自动”；compact 默认 cards，medium/expanded 默认 lines，compact 手动 cards 生效。
- [ ] 列表：已读不再改整行底色；元信息行固定整行；expanded 紧凑行按 §3.4（padding 10/16、标题 15/600 最多 2 行、meta 13、缩略图 56/圆角 10、发丝线、无行 gap、无 preview/大封面）；“N ↑” 不遮挡首行。
- [ ] 阅读页：顶栏与正文列左边线对齐，删除负 margin；标题→元信息 12、元信息→正文 24；默认只段间距不缩进；正文底部 Dock clearance 84px+safe；统一媒体操作条。
- [ ] 交互：Dock ≤5（阅读模式/收藏/AI 摘要/朗读/更多；分享进更多）；Dock 颜色统一；角标语义按 §3.7；compact 的返回进 Dock 左侧或右滑；expanded 分栏去掉关闭按钮（列表点选 + 右滑返回）；不新增只靠左上角关闭的路径。
- [ ] 设置 / 侧栏 / 登录 / Board：按 P0-A 对照 §3 修正；侧栏行 ≥48；登录卡与内容不用玻璃；Board 的列表/视图复用同一套列表规格；设置 Sheet 在 expanded + fine 指针转换为居中 Dialog/rail（按 `useWindowClass`，去掉 768 JS 断点）。
- [ ] 大字体（界面字号约 1.3×）下不溢出、不截断时间/计数等关键信息；窄容器用容器查询，不新增 335/360/379/620/640/649 视口规则。
- [ ] 三种窗口 × 深浅色截图人工评审通过；`prefers-reduced-transparency` 和性能模式至少有截图/手测。

### P4 — 打磨

- [ ] 统一按下/选中/禁用：删除 glass-buttons 的 grow + brightness + 径向高光三重按下；控件仅 scale；行/卡片/菜单项仅 state layer；已读仅标题颜色；选中按 §3 各组件唯一维度；disabled 仅 opacity .38。
- [ ] 所有 CSS/JS 动效使用 spring token（§2.9），删除硬编码毫秒/曲线；更新因规范有意改变而失效的测试（例如 `test/glass-lens.test.mjs` 对 grow/按钮玻璃/`--nf-glass` 的断言），与 P0-A 所有者协调。
- [ ] 对比度：light、dark、stone、leaf、nord-dark 下文字 ≥4.5:1（尤其 secondary、accent 链接、danger 深色 onDanger、玻璃上的实心卡片；P4 实测 stone 的 62% secondary 仅 3.31:1，已把 token 提到 75%）；发现不达标先改 tokens，不改组件色值。
- [ ] `prefers-reduced-motion` / `html[data-reduce-motion]`、`prefers-reduced-transparency`、`data-nf-perf=frosted/true`、`forced-colors` 全部有降级；玻璃在降级下变成实心平面。
- [ ] 空状态、加载骨架、错误提示统一：标题/文案/按钮用 §3 组件；错误用 Banner/Sheet 而不是 Toast；加载不阻塞已有内容。
- [ ] 焦点环在键盘下可见（不得在触控输入后全局隐藏仍可键盘使用的控件）；检查所有 icon-only 按钮的 aria-label 与角色。
- [ ] 最终重新生成 P0-A 基线并更新 `VISUAL_BASELINE.md`；本规范中的决策若有变更，先改本文件再改代码。

---

## 8. 验收口径（一句话）

- **P1 看差异**：P0-A 基线零（阈值内）视觉变化，lint/审计测试通过，变量单源、`--nf-*` 只剩别名。
- **P2/P3 看规范**：每个组件/页面在 3 种窗口 × 2 主题下符合本文尺寸、材质、状态单维度、48 命中区和下半屏规则；截图差异有说明。
- **P4 看收口**：弹簧 token 无字面时长、状态无多维叠加、对比度与降级达标、基线最终更新；不再出现 9999、`!important` 叠加或同一组件定义在多个文件。

---

## 附录 A：目标 token 片段（供 P1 合入 `tokens.css`，P2/P3 切换后生效）

> 该片段是**目标值**。P1 若要让视觉零变化，请不要直接覆盖仍在使用的旧值（如 `--ds-text-large-title`、`--ds-radius-card`）；先新增不冲突的名字，P2/P3 逐组件切换，P4 删除旧别名。`--ds-touch-min` 保留现有定义 `var(--tbx-touchTarget)`。

```css
:root {
  /* spacing */
  --ds-space-xxs: 4px;
  --ds-space-xs: 8px;
  --ds-space-sm: var(--tbx-sm);
  --ds-space-md: var(--tbx-md);
  --ds-space-20: 20px;
  --ds-space-lg: var(--tbx-lg);
  --ds-space-xl: 32px;

  /* type */
  --ds-font-sans: -apple-system, "SF Pro Text", system-ui, "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif;
  --ds-text-caption: 0.6875rem;
  --ds-text-footnote: 0.8125rem;
  --ds-text-body: 0.9375rem;
  --ds-text-headline: 1.0625rem;
  --ds-text-title: 1.25rem;
  --ds-text-reader-title: 1.625rem;
  --ds-text-large-title: 2.125rem;
  --ds-weight-regular: 400;
  --ds-weight-medium: 500;
  --ds-weight-semibold: 600;
  --ds-weight-bold: 700;
  --ds-leading-tight: 1.25;
  --ds-leading-ui: 1.3;
  --ds-leading-copy: 1.45;
  --ds-leading-reader: 1.8;
  --ds-leading-reader-heading: 1.35;

  /* radii */
  --ds-radius-xs: 6px;
  --ds-radius-sm: 10px;
  --ds-radius-md: 14px;
  --ds-radius-lg: 20px;
  --ds-radius-sheet: var(--tbx-sheet);
  --ds-radius-full: 999px;

  /* structure / sizes */
  --ds-touch-min: var(--tbx-touchTarget);
  --ds-row-min: 52px;
  --ds-topbar: 56px;
  --ds-icon-button: 44px;
  --ds-primary-button: 50px;
  --ds-dock-height: 60px;
  --ds-row-pad-block: 10px;
  --ds-disabled-opacity: 0.38;
  --ds-reader-dock-clearance: calc(84px + env(safe-area-inset-bottom, 0px));
  --ds-safe-top: max(env(safe-area-inset-top, 0px), var(--toolbox-safe-area-top, 0px));
  --ds-shadow-flat: none;
  --ds-shadow-raised: 0 4px 14px rgb(0 0 0 / 0.10);
  --ds-sheet-bg: var(--background);
  --ds-star: #F29900;
  --ds-switch-off: rgb(120 120 128 / 0.20);

  /* glass · chrome */
  --ds-glass-chrome-bg: rgb(255 255 255 / 0.48);
  --ds-glass-chrome-rim: inset 0 1px 1px rgb(255 255 255 / 0.95),
    inset 0 -1px 1px rgb(255 255 255 / 0.45),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.60);
  --ds-glass-chrome-shadow: 0 6px 18px rgb(0 0 0 / 0.14);
  --ds-glass-chrome-filter: blur(2px) saturate(180%) brightness(1.05);
  --ds-glass-chrome-fallback: var(--ds-card);

  /* glass · menu */
  --ds-glass-menu-bg: rgb(255 255 255 / 0.84);
  --ds-glass-menu-rim: inset 0 1px 1px rgb(255 255 255 / 0.75),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.75);
  --ds-glass-menu-shadow: 0 18px 50px rgb(0 0 0 / 0.20);
  --ds-glass-menu-filter: blur(24px) saturate(180%);
  --ds-glass-menu-fallback: var(--ds-sheet-bg);

  /* z-index */
  --ds-z-base: 0;
  --ds-z-sticky: 10;
  --ds-z-dock: 20;
  --ds-z-overlay: 30;
  --ds-z-modal: 40;
  --ds-z-toast: 50;

  /* legacy host bridges — 新组件禁用 */
  --ds-radius-card: var(--tbx-card);
  --ds-radius-control: var(--tbx-control);
  --ds-radius-row: var(--tbx-control);
  --ds-radius-small: var(--tbx-badge);
  --ds-radius-button: var(--tbx-button);
}

.dark, [data-theme="dark"], [data-theme="nord-dark"] {
  --ds-sheet-bg: var(--surface);
  --ds-star: #FF9F0A;
  --ds-switch-off: rgb(120 120 128 / 0.36);
  --ds-shadow-raised: 0 4px 14px rgb(0 0 0 / 0.40);
  --ds-glass-chrome-bg: rgb(40 40 44 / 0.46);
  --ds-glass-chrome-rim: inset 0 1px 1px rgb(255 255 255 / 0.28),
    inset 0 -1px 1px rgb(255 255 255 / 0.10),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.18);
  --ds-glass-chrome-shadow: 0 6px 18px rgb(0 0 0 / 0.45);
  --ds-glass-menu-bg: rgb(44 44 46 / 0.86);
  --ds-glass-menu-rim: inset 0 1px 1px rgb(255 255 255 / 0.22),
    inset 0 0 0 0.5px rgb(255 255 255 / 0.22);
  --ds-glass-menu-shadow: 0 18px 50px rgb(0 0 0 / 0.55);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
    --ds-sheet-bg: var(--surface);
    --ds-star: #FF9F0A;
    --ds-switch-off: rgb(120 120 128 / 0.36);
    --ds-shadow-raised: 0 4px 14px rgb(0 0 0 / 0.40);
    --ds-glass-chrome-bg: rgb(40 40 44 / 0.46);
    --ds-glass-chrome-rim: inset 0 1px 1px rgb(255 255 255 / 0.28),
      inset 0 -1px 1px rgb(255 255 255 / 0.10),
      inset 0 0 0 0.5px rgb(255 255 255 / 0.18);
    --ds-glass-chrome-shadow: 0 6px 18px rgb(0 0 0 / 0.45);
    --ds-glass-menu-bg: rgb(44 44 46 / 0.86);
    --ds-glass-menu-rim: inset 0 1px 1px rgb(255 255 255 / 0.22),
      inset 0 0 0 0.5px rgb(255 255 255 / 0.22);
    --ds-glass-menu-shadow: 0 18px 50px rgb(0 0 0 / 0.55);
  }
}
```

> `--ds-lens` 是动态变量，**不在 tokens.css 中静态定义**：由 `design/lens.js` 按元素尺寸写入，未写入时 `var(--ds-lens, blur(12px))` 回退到 12px 模糊。

> 降级实现（组件 CSS 必须显式写）：`prefers-reduced-transparency: reduce` 或玻璃降级时，chrome 用 `--ds-card`、menu 用 `--ds-sheet-bg`，`backdrop-filter: none`、不应用 `--ds-lens`；`data-nf-perf=true` 时所有 `backdrop-filter` 关闭并改用 flat/raised。`--ds-glass-*-filter` 仍保留用于正常档与 frosted 档。

---

## 附录 B：本文引用的事实清单（便于核对）

- 宿主 `--tbx-*` 的实际 CSS 定义：`src/design/tokens.css` 末尾生成块（9 个，见 §2.1）；生成器与支持 key：`scripts/ci/glass_tokens.py`；宿主源：`core-ui/.../ToolBoxTheme.kt`（`ToolBoxRadii control=12, badge=8, denseSurface=16, button=999, card=26, sheet=34`；`ToolBoxSpacing xxs=4, xs=8, sm=12, md=16, lg=24, xl=32, twoHalf=20`；`ToolBoxSizes touchTarget=48, topBar=56, primaryButton=50, denseRow=56`）。
- 现有 NextFlux 值（示例）：`--ds-space-xxs..xl = 4/8/12/16/24/32`；`--ds-row-min=44`；`--ds-topbar=48`；`--ds-text-large-title=1.5rem`、`title=1.125rem`、`headline=.9375rem`、`body=.9375rem`、`subhead=.8125rem`、`section=.75rem`、`caption=.6875rem`；圆角 `card=--tbx-card(26)`、`control=--tbx-control(12)`、`button=--tbx-button(999)`、`small=--tbx-badge(8)`、`sheet=--tbx-sheet(34)`；`--nf-card-radius=26px`；列表卡 22px；浮动 Sheet 38px。
- 现有组件值：列表头 60/8-16；动作胶囊 44、工具栏按钮 40、侧栏触发 44；筛选 tab 36；`.nf-set-row` 52/10-16；开关 64×28、thumb 40×24；Sheet 8px 边距/34 或 38 圆角；菜单项 44 高/15 字号；`--ds-row-min` 44；`reader-dock` 60 高、6 项、z 45；朗读条 z 44；长按菜单 z 9998；标题过滤 Toast z 9999；`--nf-glass`（浅 .48 / 深 .46）、`--nf-menu`（浅 .84 / 深 .86）、`--nf-glass-filter` blur(2px)，Sheet blur(30px)，菜单 16/24px。
- 动作/状态：`glass-buttons.css` 现有 `--nf-press-grow: 1.045`、brightness 1.08、径向高光；`--ds-press-scale: .965` / row .985 被重置为 1；`lens.js` 的 target 目前含所有 `.button--*`；`ios27.css` 现有选中/已读/整行底色逻辑。
- 窗口：`READER_MIN_WIDTH=600`（`src/reading/readerLayout.mjs`、`docs/foldable-reader.md`）；现有阅读器宽屏条件 `@media (min-width: 800px) and (pointer: fine)`；`use-mobile.jsx` 的 1024/768/640 断点；`Settings.jsx` 的 `chooseSheet` 用 `<768` 或 coarse pointer。
- 截图基线由 P0-A 任务提供：`test/browser/visual.spec.js`、`playwright.config.js`、`VISUAL_BASELINE.md`（本任务未创建、未修改）。
