# NextFlux 新 UI · Apple HIG 设计验收标准（v2.2.9）

- 适用版本：NextFlux **2.2.9 / versionCode 304**（未签名 `.tbx` 候选包，待实包验收签收）
- 对照基准：Apple Human Interface Guidelines（触控目标、可读性/颜色对比、材质与层级、动效、无障碍）
- 主验证环境：Chromium 159 · Playwright 1.58.2 · 393×852 浅色与 320×680 深色 · 合成 ToolBox/Miniflux/缓存数据
- 自动证据：`test/browser/new-ui-hig.spec.js`、`new-ui-icons.spec.js`、`new-ui-gestures.spec.js`、`new-ui-smoke.spec.js`、`new-ui-sync.spec.js`（随 `npm run test:browser` 运行）

> 本文件是验收标准与实测记录，不是对真机性能的签收；真机 Android WebView 的帧率、模糊合成与折叠屏行为仍需单独验收。

## 1. 常用触控目标

**标准**

- 所有可点击控件（按钮、开关行、分段控件、滑块、输入框、关闭/返回/图标按钮）的命中区域不小于 **44×44 CSS px**；产品实现使用 `--touch-target: max(48px, var(--tbx-touchTarget, 48px))`，默认 48px。
- 相邻独立控件间距不小于 8px；整行可选择控件最小高度 48px；图标按钮保持 48px 命中区，可见圆形可小于命中区（通过透明边框扩展）。
- 纯正文内的文字链接遵循 HIG 的 inline text link 例外，不强制 44px 高度；标题、工具栏和列表行仍必须是独立可达控件。
- 图标按钮必须提供 `aria-label` / 可见文字；手势可完成的动作必须同时有点击按钮（例如面板有关闭按钮，返回有 `aria-label="返回"`，下拉关闭不替代点击关闭）。

**实测（2.2.9，393×852 浅色）**

| 界面 | 控件举例 | 最小实测 | 结果 |
|---|---|---|---|
| 列表顶栏 | 侧栏圆钮 48×48、标题 106×48、AI 合并/状态胶囊 ≥48×48、更多 48×48、底部按钮 360×48 | 48px | 通过 |
| 正文 | 来源胶囊 136×48、底栏 4 项 79×54 | 48px | 通过 |
| 阅读外观 / 面板 | 关闭 48×48、分段 112×48、字重/字体 chips ≥52×48、滑块 input 高 48 | 48px | 通过 |
| 侧栏 | 收起 48×48、导航行 280×48、分类/添加 48×48、账户行 184×48 | 48px | 通过 |
| 设置 / 添加菜单 / 新增订阅 | 返回/关闭 48×48、设置行 349×48、添加行、OPML/分类输入 | 48px | 通过 |
| 搜索 | 输入框高 48、清空按钮 48×48、结果行 ≥48 | 48px | 通过 |
| 看板主题 | 主题来源按钮 `.topicRef` | ≥48px | 通过 |
| 登录 | API Token/用户名切换、输入框、显示/隐藏密钥按钮、提交 | 48px | 通过（2.1.1 修复） |

- 2.1.1 修复：登录页“显示/隐藏 Token/密码”按钮原为 32×32，现通过 v2.css 扩大到 48×48 命中区并保持图标中心不变；对应输入框右侧预留 48px 以避免文字被遮挡。
- 唯一小于 44px 的可见 `a` 是正文标题链接（高 30px）与正文内联链接（高 20px），属于 HIG inline text link 例外；无障碍测试中不把它们计为失败。

## 2. 文字对比与可读性

**标准**

- 正文、列表标题、次要文字、弱提示、强调链接和危险操作文字：**WCAG AA 4.5:1**（普通文本）；大号文本与图标/边框等非文本语义元素不低于 3:1。
- 覆盖 5 套主题：浅色 `light`、深色 `dark`、石灰 `stone`、叶子 `leaf`、深蓝 `nord-dark`；覆盖 `--paper`、`--canvas`、`--card-bg`、`--sheet-bg` 四种底色以及 `--accent`/`--danger` 实心按钮。
- 正文默认 16px、行高 1.8、最大行宽 65ch；用户字号可放大到 26px，界面字号随系统缩放不产生横向滚动。
- 正文不使用玻璃材质做底；玻璃只用于浮动控件和面板，长期阅读区域保持纯色 `--paper`。

**2.1.1 关键实测对比度（≥4.5:1 除注明外）**

| 主题 | ink / paper | second / paper | muted / paper | muted / canvas | accent / paper | on-accent / accent | on-accent / danger | gold / paper（≥3） |
|---|---|---|---|---|---|---|---|---|
| light | 18.58 | 6.61 | 5.34 | 4.82 | 6.06 | 6.06 | 5.66 | 5.65 |
| dark | 17.00 | 8.47 | 6.75 | 7.16 | 7.48 | 6.92 | 6.20 | 9.92 |
| stone | 13.85 | 5.88 | 5.69 | 5.06 | 5.69 | 6.14 | 4.83 | 5.23 |
| leaf | 14.22 | 6.43 | 5.74 | 5.20 | 6.74 | 7.26 | 4.83 | 5.24 |
| nord-dark | 16.44 | 8.87 | 7.34 | 7.81 | 8.33 | 8.00 | 7.25 | 10.46 |

- 2.1.1 修复：浅色 `--danger` 从 `#d92d20` 调深为 `#c82318`（原在石灰/叶子 `--sheet-bg` 上 4.17/4.22，在画布上 3.98–4.06）。调整后 `--danger` 在全部浅色主题的 paper/canvas/card/sheet 上最低 4.67:1（light canvas），石灰 4.67、叶子 4.75，`--on-accent` 白字配危险按钮 5.66:1；深色/深蓝保持 6.2:1 以上。
- 所有主题的 `--ink/--second/--muted/--accent/--danger` 对四种底色均 ≥4.5:1；`--gold` 在纸色上 ≥5.2:1（用于星标/强调图标，超过 3:1）。
- 玻璃控件提高不透明度后的材质基线：Dock 表面 light 0.68 / dark 0.74 / 自定义主题 0.68；顶栏胶囊 light 0.52 / dark 0.62；面板 0.88–0.92。任意照片上仍建议通过实机对比度截图复核复杂背景。

## 3. 材质、层级与透明度

**标准**

- 液态玻璃只用于浮动 chrome：顶栏圆钮/胶囊/来源胶囊、阅读 Dock、朗读条、底部面板；不铺满正文与卡片本体（卡片使用 `--card-bg`/`--canvas` 实底与柔和投影）。
- 四档可降级，且每档必须有可见、可交互的完整功能：

| 档位 | 背景与折射 | 验证值 |
|---|---|---|
| full 液态玻璃 | `::before` 使用 SVG `feDisplacementMap` 透镜 + `blur(1.8px) saturate(195%) brightness(1.05)`；`::after` 独立外投影 | `--lg-lens: url(#lg-lens-0)`，backdrop 含 `url("...")` |
| frosted 经典毛玻璃 | 不启用 SVG 透镜，保留 `blur(12px) saturate(165%) brightness(1.04)`，表面仍为半透明 `--lg-surface` | computed `blur(12px) saturate(1.65) brightness(1.04)` |
| light 流畅省电 | 全部玻璃面改为 `--card-bg` 实底、无 `backdrop-filter`、0.5px 内描边 | `none` + `rgb(255, 255, 255)` |
| extreme 极致省内存 | 同 light，并移除阅读进度条、卡片投影、全部 transition/animation 设 0ms，关闭 SAFE lens | 元素 transition 0s |
| `prefers-reduced-transparency: reduce` | 玻璃面与玻璃面板改为 `--card-bg` 实色、无 backdrop | 静态规则校验 |
| `prefers-contrast: more` | `--muted/--second/--line` 提升为 `--ink`，玻璃面改实底 | 静态规则校验 |

- 安全区：`--safe-top` 同时取 `env(safe-area-inset-top)` 与 `--toolbox-safe-area-top`；`manifest.ui.edgeToEdge=true` 让 WebView 全屏沉浸到系统状态栏下方，取消宿主整页避让造成的顶部白带。若右栏折叠屏宿主仍通过 `HostCapabilityScreens.kt` 注入 `statusBars ∪ displayCutout` 的 `topDp`，浮岛按钮位于安全区内，但背景与滚动内容 100% 穿透至 `y=0`；`.nf-pane-list`/`.v2ListBody`/Virtuoso 外层/`.articleScroll` 自身不得设置 `padding-top:var(--safe-top)` 或 `top:var(--safe-top)` 裁掉内容，安全偏移只放在滚动内容内部的 `.v2ListTopPad`/`.articleScroll` padding-top。底部 Dock/面板/登录页使用 `--safe-bottom`；正文不贴边。
- 深度顺序：正文 < 顶栏浮层 < 阅读面板/底部 Sheet < 抽屉 < 弹窗/灯箱；面板的 `::before` 只负责透镜与内高光，`::after` 只负责外阴影，避免阴影进入透镜采样造成边缘偏移。

## 4. 动效与手感

**标准**

- 只改变合成层属性（`transform` / `opacity`），不触发布局抖动；进入、退出、反向和打断都必须连续；界面在动画中仍可点击（或明确 inert/不可点避免误触）。
- 时长范围：微交互 80–260ms；页面/面板转场 180–340ms；列表首屏每行 340ms、间隔 24ms、最大延迟 144ms；正文推入 310ms；退出在快速滑动时最短 95ms。
- `prefers-reduced-motion: reduce` 或应用内“减弱动效”：关闭列表级联/正文推入/滚轮动画，保留状态切换与可操作反馈；`extreme` 与“流畅省电”同时关闭非必要过渡。
- 系统返回 / Escape / 点击遮罩 / 下拉关闭不能重复触发或穿透关闭下层；按住、多指、滚动中拖动必须回到原位。

**实测（2.1.1，393×852 合成数据）**

| 项目 | 结果 |
|---|---|
| 默认首屏列表入场 | 5 条可见行各触发 1 次 WAAPI 动画，duration 340ms（6 条种子为 6 次，延迟 0/24/48/72/96/120ms） |
| 减弱动效（系统） | 同一路径 WAAPI 入场动画 **0 次**；`.glassOrb`/卡片 computed transition/animation duration 均 ≤0.001s（实测 1e-05s） |
| 正文右滑/多指打断 | 右滑跟手；第二指按下后阅读页与底层列表均回到原位（left=0, transform none）；松手不跳；确认返回后无重复动画 |
| 正文推入/退出 | 310ms 双层联动（阅读页 100%→0，底层列表 translate 23%、opacity 0.82→1）；退出按当前位置计算时长，最小 95ms |
| 底部 Sheet | 进入 320ms spring；下拉超过 `min(108px, 32% 高度)` 关闭；关闭动画 190ms；Escape/系统返回先关闭 Sheet 再处理正文 |
| 收藏星标 | 开启 380ms、取消 220ms 的图标微弹；减弱动效/低性能下跳过 WAAPI |
| 文末上拉 | 16px 死区、80px（约 72–90px）提交阈值、松手即切换（无悬停等待）；峰值回拉 ≥12px 撤销；仅从已触底 `.articleScroll` 或 `.nextRow` 起手，同一次手势甩到底不会误切 |
| 极省档 | 过渡/动画 0ms，进度条隐藏，卡片阴影移除 |

## 4.1 屏幕滑动返回与侧栏手势

- 系统左侧 0–10px 留给 Android 系统返回；仅 `x > 10px` 才进入网页手势。
- `all / search / board / feed / category / starred`（且未打开正文、抽屉或任何 `.sheetVeil`/`.lightbox`/`dialog[open]`、未命中 `pre/table/input/textarea/select/[role=slider]` 等横滚元素、单指）右滑：`.nf-stage` 跟手 `translate3d(x,0,0)`，超过 `宽度×0.30` 或新鲜快滑（`x>50 && v>0.6 && 末次移动距今 <100ms`）调用 `nav.goToday()`；未超阈值、回拉 ≥28px 或长按后松手弹回；减弱动效/低性能跳过回弹过渡；多指、resize、路由变化、弹层出现、失焦/隐藏立即复位且不导航；滑动后抑制一次误触 click。
- 正文打开时由 ReaderView 右滑返回处理，屏幕级手势让位，不双触发；2.4.20 起改为挂在 window capture 的顶层控制器：仅跳过 `.v2Bar`/`.dock`/`.speechBar`、表单/可编辑元素、`pre`/`table` 与已打开弹层；正文/链接/图片/`<video>`/选区/调用 stopPropagation 的子节点以及开文入场动画期间均可起滑，其余内容一律可触发。单栏正文右滑锁轴角比为 1.2（左缘 18px 锁轴），2.4.19 起取消距离/快滑/回拉阈值：识别为右滑并在松手时即返回列表，再短也不回弹；仅 touchcancel/中断/弹层等 cancelled 情形保留 280ms 回弹。 2.4.24：提交前重查全部可见遮罩，项目内弹层由 MutationObserver 在出现当帧即中断；`pre`/`table` 横滚由顶层控制器接管（阻止 Chromium overscroll 历史导航且只滚文章不返回）；移除返回专用速度/时间采样与每次移动的弹层扫描，2000 段长文 121 次移动取消路径中位 26.8ms→2.0ms（查询 121→1 次）。
- 正文文末 `.articleScroll` 上拉：仅当本次 `touchstart` 时已满足 `scrollTop + clientHeight >= scrollHeight - 6`（或直接按在 `.nextRow`）才成为候选；单指纵向锁定，16px 死区，80px 阈值，松手时峰值回拉 <12px 才提交一次；多指、横向滚动祖先、选区、控件、预格式块、弹层、文章/路由变化、取消、非底部均复位且不提交；同一次手势滚动到/甩到底不误切；末篇没有下一篇按钮也不回绕；按钮点击仍可切换下一篇。
- `today` 且未打开抽屉时，左侧 `10–36px` 右滑打开侧栏；侧栏打开后支持左滑跟随位移，超过 `min(108px, 面板宽×0.30)` 或快滑关闭，未超阈值/多指/取消回弹；关闭时用 `usePanelMotion().dismiss()` 保持退出动画与无障碍语义。
- `设置 → 阅读 → 滚动时标记为已读` 绑定既有 `settings.markAsReadOnScroll`（默认关，不改存储 schema），与列表滚动观察使用同一配置项；写入即持久化并可重载恢复。
- 侧栏手风琴模式（`defaultExpandCategory` 关闭）一次只展开一个分组；历史多 true 状态优先当前分类/源路由所属组，其余折叠；源路由所属组在已展开集合中时优先。分类展开映射切换登录账号时重置。侧栏滚动按账户记忆 `scrollTop`、首个可见源行锚点及屏内偏移，重开首帧恢复并在数据/字体稳定前有限次校正（偏移 >8px 时最多三次），用户主动滚动或外部滚动偏移后立即停止自动恢复且不覆盖记忆。

## 4.2 全局筛选与 AI 配置

- 全局筛选（未读/全部）与独立 `#/starred` 路由的收藏覆盖分离：仅离开独立收藏路由时恢复用户自己的全局筛选，手动在列表选择的“收藏”经外部 hash、打开正文、切源/分类/Today 后保持不变；列表标题、侧栏“全部未读/全部文章”、滚动已读与计数读取同一有效筛选。
- AI 配置模型列表请求绑定 profile、端点、API Key、模型与请求代次；切换 profile/端点/API Key 清空列表并失效在途请求，迟到响应不回填新配置的模型能力；刷新成功只回填匹配模型的目录能力，不覆盖用户手填上下文/输出上限。

## 4.3 AI 合并按钮合一

- 今日列表顶部不再渲染独立的 AI 合并进度/失败横条（无 AI `.mergeStrip`）；仅保留列表自身加载失败时的 `.mergeStrip.error` 错误条与重试。
- 顶栏 `.pillBtn.mergeAction` 同时承担「启动合并 + 实时状态」，不再承担原列表 ↔ 合并视图切换：
  - 空闲（包括已有合并结果）：`Layers2` + `AI 合并`；点击启动合并/增量合并（无候选时提示不足或走重新合并），绝不切回原列表。
  - 合并中：`v2-spin.sm` + 精简阶段文字（`比对 N 篇` / `核对 N 篇` / `复核 N 篇` / `拆分重试`，回退 `合并中`）；`title`/`aria-label` 含完整阶段与点击停止；点击直接取消合并；393/846px 限宽省略避免挤压标题，320px 隐藏文字仅保留转圈态且顶栏无横溢。
  - 失败：不渲染横条；同一错误原因只触发一次去重 toast（重复状态不叠加）；按钮切换为危险色 `重试合并`，`title`/`aria-label` 含完整原因，点击清错并重新发起合并。
- `···` 菜单承接低频视图切换：仅 `isToday` 且未选收藏筛选、已有有效合并组时显示 `查看原列表` / `查看合并视图`；合并完成后仍默认自动进入合并视图。`查看原列表` 只改变当前视图，不改变顶栏按钮语义。
- 自动验收：`new-ui-hig.spec.js` 覆盖空闲/合并中/失败均无 AI `.mergeStrip`、已有合并组仍为 `AI 合并` 且点击启动、菜单切换原列表/合并视图、忙时点击取消、失败 toast 去重与重试、320px 顶栏无溢出与触控目标。

## 4.4 2.1.7 顶部留白与全应用浮岛

- 顶部留白对齐 DSH-Go：`manifest.ui.edgeToEdge=true`；`.v2Bar` 顶边距为 `calc(var(--safe-top) + 4px)`（浮岛 `::before` 内缩 3px，safe-top=0 视觉约 7px；safe-top=32/44px 时不再多垫），横向边距 12px（视口 ≤420px 收紧 gap 4px）；`.v2ListTopPad` 为 `safe + 56px`、`.articleScroll` / `.boardScroll` / `.searchScroll` 顶内边距 `safe + 58px`、`.copy [data-article-anchor]` 滚动留白 `safe + 60px`（与浮岛底边保留约 2px 呼吸间隙）。
- 浮岛统一为 DSH-Go 三浮岛毛玻璃胶囊语言：`.scopeTitle`（列表/看板）、`.searchInputWrap`、`.authorPill` 均为 48px 高、999px 圆角、`position: relative; isolation: isolate`，`::before { inset: 3px 0; background: var(--lg-surface); box-shadow: var(--lg-edge-rim); backdrop-filter: var(--lg-lens, blur(12px)) var(--lg-post) }`，`::after { inset: 3px 0; box-shadow: var(--lg-drop) }`。列表 `.scopeTitle` 为 button，仅 `button.scopeTitle:active` 做按压缩放；看板静态标题为 div、无按压反馈。
- 底部 `.dock.glass`、`.speechBar.glass` 与顶部浮岛共用 `--lg-surface` / `--lg-edge-rim` / `--lg-drop` / `--lg-post`；浅/深玻璃表面与柔阴影略增强辨识度，五主题文字对比仍 ≥4.5:1。`frosted`、`perf=true`（light）、`extreme`、`prefers-reduced-transparency` 覆盖全部新浮岛，降级不透出 `backdrop-filter`。
- 搜索框 `:focus-within` 仅通过 `::before` 阴影做 1px 轻柔主色高亮，保持 999px 胶囊不破形。
- 窄屏适配：393px（含合并忙态 `比对 13 篇`）与 320px 下 `.scopeTitle` 与右侧 `.glassPill` 不碰撞、`"今日未读"` 不截断、`v2Bar` 无横向溢出；846px 双栏约 300px 列表列隐藏计数/箭头并收紧字号与内边距，标题仍完整显示。自动验收见 `new-ui-hig.spec.js` 的 2.1.7 用例。
- SVG 折射透镜（`liquid-glass.js` TARGETS）覆盖 `.v2Bar .glassOrb`、`.glassPill`、`.scopeTitle`（列表与看板）、`.searchInputWrap`、`.authorPill` 与 `.toolWrap .dock.glass`、`.speechBar.glass`；胶囊目标 `inset: { top: 3, right: 0, bottom: 3, left: 0 }` 与 `::before` 对齐（Orb 3px、Dock/朗读条 0）。`--lg-lens` 必须为 `url(#lg-lens-N)`，对应 `<filter>` 含 `<feDisplacementMap>` 且 `<feImage>` 宽高等于 `::before` 视觉面；ResizeObserver 在标题/数量/视口变化时重建贴图尺寸，不拉伸旧图。

## 4.5 2.1.9 全屏沉浸与极简改版

- 全屏沉浸：`manifest.ui.edgeToEdge=true`，移除 `.v2Bar::before` 的 84%/46% 白色渐变底条（`display:none; background:none`），卡片/图片/正文 100% 穿透到 `y=0` 与三枚真液态玻璃浮岛/系统状态栏正下方；外层滚动容器不裁切 `y=0`（仅内容内部 topPad 偏移）。`.editionLine` 为列表流内非 sticky 头行（`position: static`，padding `1px 16px 8px`），随列表滚走。
- 阅读器隐身：`.articleScroll` 下滚（`scrollTop > 48` 且累计下行 `> 16px`）隐藏 `.v2Bar` 与 `.toolWrap`（`opacity:0` + 自身及后代 `pointer-events:none!important`，过渡 180ms），点击穿透到正文；上滑累计 `> 12px`、回到 `scrollTop <= 24px` 或轻点正文空白（不拦截 `a/button/img/video/audio` 与选区）立即浮现；活跃 `.speechBar` 及其后代保持可见可交互，Dock 同步隐藏；`reducedMotion`/`extreme` 遵循全局时长降级；不影响右滑返回与触底上拉。
- 卡片减法：保留 20px 圆角卡片形态；移除 `.unreadDot`，仅用字重与灰度区分未读（`600` + `--ink`）与已读（`450` + `--muted`），已读选中恢复 `--ink`/`600`；常规标题 `-webkit-line-clamp: 2`、`letter-spacing: -0.015em`；缩略图统一 4:3（普通 64×48、卡片 56×42、大图 96×72）；卡片内边距统一 14px；合并组样式与行为不变。
- 极窄屏计数：`320px` 下 `@container (max-width: 310px)` 不再隐藏 `.scopeCount` 与箭头，今日标题在容器宽度 ≤310px 时精简为 `今日`（显示 `今日 N ∨`），计数/箭头同时可见且标题不裁切、顶栏零溢出；393px 全宽与 846px 全宽保留 `今日未读 N ∨`；846px 双栏约 300px 列表列同样走 `今日 N ∨` 紧凑态。
- AI 退居幕后与菜单瘦身：空闲文案 `整理今日`、失败 `重试整理`，忙态保留转圈+阶段文字/320px 纯转圈+点击停止；今日未读为 0 且无合并组、不忙、不报错时隐藏合并按钮；`···` 仅保留查看原列表/查看合并视图（有组时）、搜索、全部标为已读、立即同步、外观与阅读设置。卡片模式切换保留在 `QuickAppearanceSheet` 的「列表独立卡片」开关。AI 配置把上下文预设（1M/2M/4M）/输出上限/思考强度/摘要提示词收进默认折叠的「高级参数」区块，首层保留配置源、名称、Base URL、API Key、模型、协议、测试连接与保存。
- 轻震动：`src/toolbox/haptics.js` 提供 `lightHaptic()` 安全封装（宿主 haptics 或 `navigator.vibrate(8)`，不支持时静默 no-op）；合并组标已读成功与触底上拉提交时触发。
- 同步页收口：`设置 → 同步与通知` 为唯一配置入口，自动同步间隔改成单行 5 段 `v2Seg`（`手动 | 5分 | 15分 | 30分 | 1时`，完整读屏 `aria-label` 为 `5 分钟`/`1 小时` 等），不再使用 `<select>` 或散落 `.v2Chip`；实时状态（运行中/同步中/已停止/上次/下次或红色警告）直接显示在「后台持续同步」开关下方，移除「后台同步状态 ›」跳转行；侧栏「后台同步」弹窗改为纯状态面板（状态/上次成功/预计下次/错误 + `立即同步`，底部按钮完整可见），不再重复开关或间隔选项。
- 正文与灯箱真机修复：`.copy blockquote` 文字改用 `var(--ink)` 与正文同色（保留左侧色条与浅底）。正文右滑返回：`hasHorizontalScrollableAncestor` 跳过 `.articleScroll` 自身（宽图/宽表导致 `scrollWidth > clientWidth` 不再阻断普通段落右滑），从 `table`/`pre` 内右滑走局部横向滚动且不返回；`.nf-pane-reader, .articleScroll { touch-action: pan-y }`；`touchmove` 非被动，仅锁横向轴后 `preventDefault()`；统一 `performance.now()`，锁轴阈值 `8px`、角度锁 `1.2`、提交 `0.28`。灯箱 `.lightbox`/`img`/`p` 加 `touch-action:none`、`-webkit-touch-callout:none`、`user-select:none`，`img` 加 `will-change:transform`；触摸改由原生非被动 Touch Events 按 `touch.identifier` 驱动缩放/拖动/双击/背景关闭，`PointerEvent` 仅处理非 touch；`touchcancel` 只移除对应触点不丢剩余手指；CDP 真实多指用例覆盖 pinch≥1.8x、单指拖动、双击 2.2x/复位、竖图不裁顶与点背景关闭。

## 4.6 2.1.10 液态玻璃全面收口、正文加速与预加载

- **阅读引擎（t8nb72）**：常驻复用阅读 Worker（id 隔篇、新篇自动取消旧篇、空闲 30s/后台回收、崩溃重建）；首帧 96 ops/8ms 且挂载当前批时流水线预取下一批；parser/analyze/normalize 热点提速（4KB/25KB/120KB 全流程约 -40%~-50%，≤16KB 单批）；安全清洗零降级（script/event 属性/style/javascript: 零泄漏）。
- **预加载（prefetch.js）**：`prefetchArticleReading` 本地 DB + 独立常驻 `reading:collect` Worker，12 篇/2MB LRU，键 `${serverUrl}|${userId}|${articleId}|${contentRevision}`，切号/登出/revision/TTL/HTML 摘要/后台/extreme 自动失效，零网络；ReaderView `getPrefetchedReading` 完整传 `revision/html/title/baseUrl/shownOriginal` 命中直渲并回退，邻篇 `nextUnread/nextArticle/prevArticle` idle 预热；ListView 卡片 `onPointerDown` 抢跑 + 首屏稳定 idle 预热前 2 篇未读；`getReadingEngineStats()` 暴露 Worker 复用/缓存命中。
- **Layer-1 全套液态玻璃（5 套主题）**：Layer 0 主画布/正文/文章卡保持零 blur；SVG `<feDisplacementMap>` 严格限定 7 类常驻浮岛；其余上层级组件统一 CSS 玻璃材质与降级：`.sheetBox.glassPanel`（浅 ~0.76/深 ~0.74 + edge-rim + drop + blur，`.sheetBody` 仅滚过首行后启用顶部渐隐 mask）、`.sidebar`、`.loginCard`、`.toast`（Sonner `.nf-toast` class 降级）、`.summaryStop`/`.v2PrimaryBtn`（主按钮色玻璃、`.v2DangerBtn` 危险玻璃、disabled 高对比底）、`.aiActions button`、`.sheetClose`/`.sbIconBtn`/`.lightboxBtn`/`.resumeDismiss`/`.speechBtn`、`.listFootBtn`/`.nextRow`/`.joinedReadBtn`/`.resumeCard`/`.mergeStrip`/`.aiAdvancedToggle`/`.summaryProgress`/`.topicStreamPreview`、`.v2Seg` 槽与玻璃滑块、`.v2Chip`（含选中 tinted glass 与 disabled）、`.v2Switch`。`perf=true`/`extreme`/`prefers-reduced-transparency: reduce` 回退实底/关闭 backdrop-filter，文字对比 >=4.5:1。
- **顶栏与手感**：`.scopeTitle` 15px/600（<360px 14px）、line-height 1、letter-spacing -0.018em，`.scopeCount` 14px/600/居中/`--ink`（极端底图对比 5.18–6.94），chevron 去偏移；七档 320/353/360/375/393/420/846 零裁切（≤420 mergeAction max114/pad6，≤359 pad4/gap2/font12 + scopeTitle gap2/pad7，≤328 保留 48px 图标档）；846px 今日未读计数显示「篇」去重（今日未读 32 篇）；`useListMotion` 移除 translate 0 12px 入场弹跳（仅极轻 opacity 180ms）；`nextRow` 起始允许右滑返回；快速重试复用 `today-merge-error` toast id 不提前 dismiss。
- **外围收口**：BoardView `topicStreamPreview`/Modals `v2DangerBtn` 语义 class 去 inline 实色；SummarySheet inline opaque 背景移除；SearchView 去未读圆点占位；LoginView 320px URL 字号/留白与 disabled 登录按钮对比修正；软缎负责的 44/40→48px 触控与 5 个旧路径单测已并入。

## 4.7 2.1.11 字号收一档与外屏手势稳定性

- 顶栏 `.scopeTitle` 再收一档：15px/600（<360px 14px）、`.scopeCount` 14px/600（<360px 13px），中轴/间距/padding 不变；七档宽度与时长大计数仍零裁切。
- 恢复阅读位置产生的程序滚动不再被误判为用户下滚：`readingPosition.js` 标记 `data-reading-restoring`，ReaderView 在恢复事件中重置运动累计并保持 chrome 可见，返回球可点。
- 外屏触摸稳定性：ReaderView 右滑锁轴阈值降至 5px，并对右向斜滑提前 preventDefault，避免 Android WebView 先进入纵向滚动而 touchcancel；pull-next 在触底上拉超过移动阈值时先阻止原生 overscroll 再进入 16px 视觉死区，避免系统抢走后续 touchmove；`.nextRow` 起手右滑返回后 450ms 抑制其 click，防止一次手势既返回又切下一篇。

## 4.8 2.1.12 Lightbox 相册手势与玻璃/对比收口

- Lightbox 支持本篇非图标图片相册：打开收集图片列表与初始索引，显示 `1 / N` 与上一张/下一张玻璃按钮；`scale <= 1.05` 时单指左/右滑切换上一张/下一张，单指下滑 ≥90px 或快甩关闭；索引 0 时右滑 ≥90px 关闭；保留 1–5x 双指缩放、放大后拖动、双击 2.2x/复位、点背景关闭及原生非被动 TouchEvents。
- 玻璃/降级收口：`.sbIconBtn` 恢复半透明玻璃+rim，`.aiAdvancedToggle`/`.v2Switch` 补高光/blur/按压，三档降级统一覆盖 lightboxBtn/resumeDismiss/speechBtn/sbIconBtn/aiAdvancedToggle/v2Switch/v2Seg/v2Chip/v2PrimaryBtn 等全部控件并实底，extreme 下 sheetBox/sidebar/loginCard/Toast 实底；`html.light` 主按钮/选中片两端 accent 94%。
- 对比与触控：`.scopeTitle svg`/`.authorPill svg`/搜索图标/placeholder/`.dockItem.gold` 改高对比 ink/tinted；玻璃面板内 second/muted 映射高对比 ink 混合；`.resumeCard > button:first-child`、`.splitBtn` 补 48px min-height；阅读页 Toast 底部抬至 84px+safe 避开 Dock；LoginView 320px 仅服务器 URL 12px，Token/用户名/密码保持 15px 防 iOS 聚焦缩放。

## 5. 无障碍与状态

- 所有可操作元素使用原生 `button`/`input`/`select`/`textarea`，可键盘到达；`:focus-visible` 使用 2px `--accent` 外轮廓（含搜索框 `:focus-within`）。
- 对话框 `role="dialog" aria-modal="true" aria-label`，遮罩点击只在目标为遮罩时关闭；快捷键与系统返回按层级处理（Sheet > 正文 > 列表，Sidebar 层级最高）。
- 开关使用 `role="switch"` + `aria-checked`；分段 `role="tablist"/tab` + `aria-selected`；可切换视图按钮有 `aria-pressed`/`aria-current`。
- 正文阅读渲染保留 `data-font-block`、`data-reading-ready`、`data-reading-complete` 供字体加载、阅读位置与测试定位；正文图片有 `alt`，外链经宿主浏览器打开。
- 空态、加载态、失败态都有文字说明与可操作下一步；看板标记已读失败不会显示成功文案（与 `tu3xj0` 验收一致）。

## 6. 验收步骤（可重跑）

```bash
cd /tmp/nf-latest-work/examples/nextflux
npm run build
python3 package.py --preflight && python3 package.py --check

# 浏览器门禁（Playwright 1.58.2 + Chromium）
cd test/browser
NEXTFLUX_CHROMIUM=/usr/bin/chromium npx playwright test \
  new-ui-hig.spec.js new-ui-icons.spec.js new-ui-gestures.spec.js new-ui-smoke.spec.js new-ui-sync.spec.js --reporter=line
```

**通过条件**

1. `new-ui-hig.spec.js`、`new-ui-icons.spec.js` 与 `new-ui-gestures.spec.js` 全过：常用控件 ≥44px（含登录页/搜索清空/忽略继续阅读/顶栏 AI 合并按钮）、五主题文字对比度 ≥4.5:1、full/frosted/light 材质计算值正确、减弱动效下 WAAPI 入场为 0 且 CSS 时长 ≤0.001s、同步后侧栏分类与源名刷新、图标真实格式解码与账号隔离。
2. `new-ui-smoke.spec.js`（列表/正文/外观/侧栏/设置/手势/收藏保护）与 `new-ui-sync.spec.js`（同步→正文→标记已读）全过，0 pageerror。
3. 实包验收以同版本未签名 `.tbx` 解包目录为准（`verify_packaged.mjs`，393×852 浅色 + 320×680 深色）；版本与 SHA-256 必须写入验收记录。
4. 任何控制的目标尺寸 <44px、对比度 <4.5:1、减弱动效仍有 WAAPI 入场、glass 降级仍带 `backdrop-filter` 或出现 `pageerror`，该项判失败。
5. 实机补充项（不替代浏览器门禁）：折叠屏往返/外屏快速滑文、Android WebView 玻璃帧耗时、系统字体 200%、TalkBack 朗读顺序与键盘导航。

## 7. 已知边界

- 正文内联链接与标题链接不适用 44px 触控目标（HIG inline link 例外），但键盘焦点与可点击宽度保留。
- 对比度门禁针对主题 token 的静态底色与文字组合；玻璃覆盖任意图片时的瞬时对比度不做绝对数值承诺，采用提高表面不透明度、避免长文本置于玻璃上、实机截图复核来兜底。
- 本文件由 2.1.0 → 2.1.1 → 2.1.2 的复核补充：`--danger` 对比度修正、登录页显示/隐藏密钥触控目标修正、`new-ui-hig.spec.js` 与本验收标准；2.1.2 修复 Miniflux 源图标 `data` 已含 `image/type;base64,` 前缀时被重复拼接导致图标无法显示的问题，并新增 `new-ui-icons.spec.js`；2.1.3 加入图片灯箱双指捏合/单指拖动/双击缩放；2.1.4 补齐同步后 feeds/categories 刷新、冷启动上次同步时间、图标账号隔离/坏图标防抖/严格 MIME 校验、图标灰阶与圆形一致，以及忽略继续阅读/AI 停止/mergeStrip 按钮触控目标；2.1.5 新增屏幕右滑返回（all/search/board/feed/category/starred→today）、Today 左缘开侧栏、侧栏左滑关闭、“滚动时标记为已读”开关、全局筛选与独立收藏路由分离、文末正文触底上拉下一篇（无需悬停）、手势新鲜度/取消保护、AI 模型列表请求隔离，以及侧栏手风琴路由优先级/账号隔离与锚点滚动恢复；2.1.6 将 AI 合并入口与实时状态合一到顶栏胶囊（空闲 `AI 合并`、忙时转圈+精简阶段文字并可点击停止、失败危险色 `重试合并`+去重 toast），移除列表内独立 AI 合并横条，低频 `查看原列表/查看合并视图` 移至 `···` 菜单，并补充 320px 顶栏无横溢验收。 2.1.7 将 `manifest.ui.edgeToEdge` 设为 false 消除宿主状态栏安全区重复注入的顶部白条，收紧 `.v2Bar` 顶部留白并对齐全应用浮岛毛玻璃胶囊（列表/看板标题、搜索框、作者胶囊、底部 Dock/语音条共享 `--lg-*` 材质与阴影、搜索聚焦轻柔高亮），补充 320/393/双栏标题不截断与零溢出验收。 2.1.8 补齐 `liquid-glass.js` 的 `.v2Bar .scopeTitle` 与 `.searchInputWrap` SVG 折射透镜、修正 `.authorPill` inset 为 3px 0，使「今日未读」等标题与左右浮岛呈现一致真液态玻璃并随尺寸变化重建贴图。 2.1.9 改回 `manifest.ui.edgeToEdge=true` 并将 `.v2Bar` 收紧为 `safe+4px`（topPad 56/scroll 58/anchor 60），移除顶栏渐变遮罩实现内容全屏穿透到 y=0 与玻璃浮岛/状态栏下，阅读器下滚自动隐藏（自身及后代 pointer-events:none，活跃朗读条可点）/上滑回顶轻点浮现，卡片去掉未读圆点并统一 2 行标题/字重/4:3 缩略图/14px 留白，320px 显示「今日 N ∨」保计数，AI 合并改为「整理今日/重试整理」并按需隐藏、菜单瘦身与 AI 高级参数默认折叠，新增安全轻震动；同版合并同步设置单行 5 段与纯状态后台弹窗、blockquote 正文同色、正文宽内容下右滑返回与 table 横向让位、灯箱原生 Touch Events 真机手势。 2.1.10 合入常驻 Worker/解析提速与 12 篇 2MB LRU 预加载接线（Reading 命中直渲、邻篇/按下/idle 预热）、全量 22+ 上层级 CSS 液态玻璃与三档降级、顶栏 17px 中轴与七档零裁切/846 计数去重、移除列表入场 12px 弹跳、nextRow 右滑返回、快速重试同 ID 提示、Summary/Board/Modals/Search/Login 外围收口；2.1.11 将顶栏再收为 15px/600 + 14px/600（窄屏14/13），修复阅读位置恢复误隐 chrome，并强化 Android WebView 右滑/上拉触摸防取消与 nextRow 点击抑制；2.1.12 补齐 Lightbox 相册左右切图/下滑与首张右滑关闭、相册计数与玻璃导航按钮，并完成玻璃三档降级/浅色对比/48px 触控/Toast 避让 Dock/Login 320 输入字号收口。

2.1.13 修复长文懒挂载图片灯箱相册不完整：按文章图像 portal 稳定 ID 建立全篇有序相册（排除 icon），初始索引按 portal.id 定位（同 URL 多图不串位），灯箱仅按需加载当前图与前后相邻图并释放窗口外租约，保留全部既有 Lightbox 手势与样式。

2.1.13 还包含：正文图片 eager 预加载（前两张 fetchPriority=high，图片传输并发 4；列表缩略图仍 lazy）；全站 SliderRow 仅圆点 48px 热区起拖、轨道点击/滑过不改值且轨道保持 pan-y 纵滑；字体胶囊改透明外层 + ::before 玻璃填充/rim/阴影并同步三档降级；窄屏（<520px）最大行宽线性映射为正文页边距 36ch→40px / 65ch→19px / 84ch→12px，宽屏仍用 max-width: Nch；更多操作→阅读外观隔帧切换避免双层 Sheet 叠影。

2.2.0 合一版：修复阅读返回动画中断导致 pane.inert/readerExit 手势死锁（finally+超时兜底、路由/双栏/visibility/pageshow/blur/touchcancel 释放）；进度条置底；夜间侧栏去白光并改幽灵图标、深色 rim 降柔；全站玻璃边缘统一 var(--lg-edge-rim)；合并组已读按钮改透明 48px 热区 + ::before 30px 视觉胶囊，mergeStrip 按钮改 ::before；标题过滤 Toast 随返回/路由切换/dismiss 消失并加稳定 id；Toast 按列表贴底/正文 Dock 上方/朗读条上方/正文隐藏回底动态锚定；液态极光 AI 运行态（看板流式卡/摘要进度与 Dock 微光/合并胶囊，空闲无动画，reduced-motion/perf/extreme 退化为静态）。

2.2.1 封板补丁：缩略图 pending 不可见探针（1×1、不占列、失败源有界记忆、解码后淡入；缓存元数据 v4 过滤 SVG/icon/小源、content 无条件剔除 1×1 base64 占位）；ListView/BoardView 顶栏 `.listChromeHidden` 随滚动收起（顶/上滚/弹层/忙/空/错常显）；Today 全宽左→右滑开侧栏（远端起手 44px 或快甩）并补 pointer/touch 互斥兜底；所有 Sheet/Sidebar 退场补 finally+超时与 inert 复位，`.sheetHandle`/侧栏左滑补原生非被动 touch*；readerMotion 中断清理；Lightbox 解码失败回退「图片加载失败」；列表/看板/虚拟滚动容器的 overscroll-x 震动关闭；切文章/关闭/弹层清除残留选区，pull-next 重新绑定加载状态。

2.2.2：Toast 改用独立 translate 保留 Sonner 横向居中（修复内屏 >600px 右偏裁切）；`glassPill > .ai-rim-ring` 与 AI 运行态贴合；全站 7 处单边白高光统一 `--lg-edge-rim`，`.sbIconBtn`/`.resumeDismiss` 幽灵化，extreme 降级补齐；`.aiMd blockquote` 洞察卡/代码/分隔线精修；最大行宽窄屏映射改为 36ch→52px / 65ch→20px / 84ch→10px，移除阅读栏 `--reader-pad-x` 锁死；全站 5 条写路径加入纯内存乐观已读/收藏（失败按 token 回滚，持久化仍以服务器确认为前提）；FeedDot 叠层 onLoad、移除列表 0.72 淡入、透明弹层检测补 `.veil`/dialog、隐藏顶栏/Dock 切 inert；5 处主滚动流移除无效 backdrop-filter、卡片 contain，follow 模式低电量自动降档，转场/侧滑期间暂停重滤镜与极光动画。

2.2.3：正文底部进度条改为蓝→紫→粉→红渐变/圆角/12px 内缩，用 clip-path 与 data-bottom 触底加粗；视频加纯黑 poster、按元数据比例与 objectFit contain，video/audio 解码失败回退外开按钮，iframe/失败按钮 48px；`.v2PrimaryBtn`/`.aiActions button.primary`/danger 改整圈 `var(--lg-edge-rim)`；设置材质档位改单行 5 段「跟随/液态/均衡/省电/极省」并显示当前档位说明；已读条目缩略图/来源图标降饱和 0.62、标题 450+二阶色（选中态不降）。

2.2.4：顶栏安全区收紧为 safe-top（顶部内容/滚动内边距/锚点同步 -4px）；AI 极光外圈改纯 GPU 旋转 2.2s、`.ai-rim::before` 自声明 conic-gradient、`.ai-orb` 呼吸 3s+scale 0.84↔1.15；`.ai-settle::after` 改 2s 外圈跑马灯 forwards 停在 opacity 0，ListView/BoardView 定时 2150ms 消除二闪；上拉下一篇临界极光条+scale1.015，旧文 150ms 上浮淡出、新文 260ms 下滑入；useSwipeBack/Sidebar/usePanelMotion 拆分 pointer/touch 协议并处理陈旧 touch id；nextUnread 计入乐观已读；`--ai-rim-gradient` 不再依赖 root 缓存角度。

2.2.5：仅新增紧凑外屏自适应安全区：`@media (max-width: 420px) and (max-height: 680px) { :root { --safe-top: min(max(env(safe-area-inset-top,0px), var(--toolbox-safe-area-top,0px)), 41px); } }`，外屏不压状态栏同时对齐 DSH Go；内屏、普通高屏手机与 320×680 测试注入保持不变。

2.2.6：修复列表上下滚动时行高/位置抖动：SafeThumb 增加有界 `loadedThumbs`（2048 FIFO，缓存清空/切号重置），已加载过的图在滚出 IO 缓冲后回退为 in-flow 透明 `reserved` 占位（不塌列、不灰框、不重排），首次 `pending` 的 1×1 探针改为 top:13px 对齐第二列顶边，彻底消除 `loaded↔pending` 自激震荡。

2.2.7 全方面体验核查收口：续读条取消自动收起，避免列表整体跳动；计数单位统一“篇”，消除“篇未读/篇收藏/篇文章”叠词；320 外屏空闲态恢复“整理今日”文字（忙态仍图标防溢出）；空分类/未读空态文案分场景；看板已读提示条 4s 自动消失；侧栏分类改按服务端分类顺序；关于页规范文案改 Pure Liquid Glass。

2.2.8 动效统一打磨：为列表/看板/搜索/空态加入 240ms 柔和淡入；统一 pillBtn/glassOrb/navline/v2Seg/v2Switch/滑块拇指/卡片/标题/来源图标/更多按钮/顶栏/Dock/进度条/字体胶囊的弹性按压与状态过渡；灯箱切图加 180ms 图像淡入；保留 reduced-motion 全局瞬时降级。

2.2.8 追加：#910 修正源列表右滑语义——仅搜索页（唯一带返回今日按钮的子页）右滑返回今日；today/all/board/feed/category/starred 左→右滑统一打开订阅侧栏，符合左上角订阅入口；并补齐动效降级与按压曲线统一。

2.2.9 动效统一补口：左上角 scopeTitle 原名改为 block+min-width0 溢出省略号（长源名不再硬切）；列表 today/all/feed/category/starred 互切增加 240ms WAAPI 淡入（仅范围切换，同范围刷新/已读不重播，低配/减弱动态跳过）；v2Seg button 与 v2Switch 补回 transform 按压过渡；navline.sub 动画改 backwards 不再压住按压；sheetClose 0.92 按压提高选择器优先级生效。


## 2.4.22 — 内联视频原位补源

- Telegram 占位/过期视频与 Miniflux 视频附件改为原位补源播放，失败保留原文与重试（合入冬至候选补丁）。

## 2.4.23 — 内联视频补源加固

- Miniflux 视频附件（enclosures）分配 videoIndex，并按 telesco.pe 稳定媒体身份/精确 URL/索引匹配刷新视频源，修复附件失败后无法补源；正文与附件为同一视频的不同签名地址时按 path 去重，只保留一个播放器。
- 同文章同轮共享一次 embed 请求（引用计数，全部取消才中止），多视频失败不再各拉一次；刷新中失败外壳按钮禁用并显示“正在获取视频…”，纯文字/空 embed 结果保留原文与重试入口。
- 移除误提交的 `examples/nextflux/node_modules` 符号链接；`examples/nextflux/.gitignore` 改为 `node_modules` 同时覆盖目录与符号链接；版本升至 2.4.23/349。

## 2.4.25 — 冬至 P2 候选质量、全文与预取

- `articleCandidateQuality` 只把带有效 `src` 的 `img`/`video`/`audio`（含视频内 `<source>`）计为可渲染媒体，拒绝空 `img`、微小 data 占位、仅 `<br>`/空白段落及空白占位；仅视频、短正文和代码教程正例保留。
- Telegram 全文在 embed 页解析成功时立即返回，不再等待 Miniflux/Defuddle；embed 无消息或失败时回退 Defuddle+Miniflux，普通站点仍保留多候选选择并受 2.4.21 垃圾候选护栏约束。
- Today 空闲预取改为线性扫描 `selectPrefetchTargets`：排除分组与已读，按显示顺序命中两篇即停；`articleHandlers` 两处重复提取抽为共用 `extractFullText`，保持切号/切篇取消、重入不并发与旧请求晚返回语义。
- 版本升至 2.4.25/351，锁文件哈希与关于页同步。

## 2.4.27 — 回退 Telegram 默认自动全文

- 回退 2.4.26 的 Telegram 文章默认自动全文：阅读页恢复只遵循每源「进入自动全文」开关（`feedAutoFullText`），不再按 Telegram URL 自动触发；移除 `shouldAutoFullText`/`autoFullText.mjs` 与相关单测。
- 保留 2.4.25 及之前全部功能；版本升至 2.4.27/353。

## 2.4.28 — Telegram 视频首开自动补源与 URL 形态兼容

- `TelegramVideo` 首开直接向 Telegram embed 请求新鲜签名视频源并显示「正在获取视频…」，成功后原位播放；embed 失败回退原 `portal.url`，仍失败才显示失败壳并保留手动「重新提取重试」；自动补源仅一次、不循环，保留切篇取消与共享请求。
- `telegramPostEmbedUrl` 兼容 `t.me/s/<channel>/<post>`（归一化为标准 embed）与 `t.me/c/<channel>/<post>`；`extractTelegramEmbed` 按 `data-post` 严格匹配（私密路径兼容 `c/` 前缀）。
- 真实公网 `t.me/aigc1024/28910` 与 `t.me/s/aigc1024/28910?single` 验证：embed 200、`data-post` 匹配、真实 Telesco 视频 Range 206 `video/mp4`；Headless Chromium 播放 `readyState=4`、720×1280、paused=false。私密 `t.me/c/` 无公开 widget（Telegram 限制），仅做解析/匹配，真实请求会安全失败。
- 版本升至 2.4.28/354。

## 2.4.29 — 底部上滑全部标为已读可再次触发

- 修复今日/订阅/分类/全部列表底部上滑弹出的「全部标为已读」确认在取消、关闭或回弹后无法再次触发：防重锁在确认弹层关闭（取消/确认/X/Escape/下滑）、视图/源/筛选切换或未读数变化时释放；弹层打开期间与同一次手势仍防重复。
- 新增 `new-ui-hig` 2.4.29 回归 2 项：取消/X/滚离底部/切筛选/切源后再次底部上滑能重新打开；确认后未读清零再上滑不再弹出。
- 版本升至 2.4.29/355，锁文件哈希与关于页同步。
