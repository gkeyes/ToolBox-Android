---
bump: patch
---
优化宿主 SQLite 内存回收（在大量 KV/索引记录清理与内存紧张时执行 `PRAGMA shrink_memory` 与被动 WAL checkpoint）并补充真实 Android SQLite 仪器测试；修复 NextFlux 从旧版缓存迁移至原生索引时主线程长时间空白转圈问题，改为流式元数据秒开与后台分批迁移正文；NextFlux 默认进入今日、取消 AI 合并确认弹窗、提速合并（精确预聚类与有界并发），并在 AI 设置新增思考强度选项。
