# 更新说明

改动会打进 APK 的 PR（判断规则见 [CONTRIBUTING](../CONTRIBUTING.md#版本号)）在这个目录里**新增一个**文件，不改 `app/build.gradle.kts` 的版本号，也不改 `CHANGELOG.md`。文件名随意，只要不与别人重名（建议用分支名），扩展名为 `.md`，直接放在 `changes/` 下：

```markdown
---
bump: patch
---
修正……（一句话说明这次改动，简体中文）
```

- `bump` 只能是 `patch`（修复 bug）、`minor`（新功能或明显的界面变化）或 `major`（大的重新设计）。
- 正文是写给用户看的更新说明，不写“版本 x.y.z（n）：”前缀；多行会合成一条。正文不能为空。
- 一个 PR 有几处独立的改动，可以加几个文件；版本号按其中最大的一级提高一次。

`main` 上的 CI 构建 APK 前，收集测试版 `dev` 上次发布以来新增的这些文件，按最大的 `bump` 提高 `versionName`（低位归 0），`versionCode` 加 1，并把正文写进构建记录和 `dev` 的发布说明（`scripts/ci/app_version.py`）。已发布的文件留在这里即可，不需要删除。本说明文件本身不是更新说明。

## 正式版请求（显式目标版本）

需要跳级发布正式版时（例如常规更新说明最多升到 `0.45.0`，而要发 `0.50.0`），在 `changes/` 下新增一个正式版请求文件 `release-<主>.<次>.<修订>-request.md`（如 `changes/release-0.50.0-request.md`）。格式与普通更新说明相同（仍须写一行 `bump`），正文就是该正式版的 Release 说明，可以多行。

- 目标版本写在文件名里，必须是规范的三段版本号（不带前导零），并且不得低于按 `bump` 算出的常规下一版本，也必须高于 `dev` 已发布的版本。
- `main` 上的 CI 计算版本时，如果自 `dev` 上次构建以来新增了正式版请求，就把 `versionName` 设为该目标版本；`versionCode` 仍只在上次已发布版本上加 1，不再叠加请求里的 `bump`。一次构建最多新增一个正式版请求。
- 引入该请求的提交在 Android CI 成功构建并发布到 `dev` 后，`release.yml` 会自动用该次运行的签名产物创建标签 `v<目标版本>` 的正式 Release（请求正文作为发布说明）；同名 Release 已存在时跳过。也可以用 `workflow_dispatch` 手动指定 `tag` 与 `run_id` 发布。
