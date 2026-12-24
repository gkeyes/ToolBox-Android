---
bump: minor
---
新增原生 SQLite 索引记录集合接口（`ToolBox.storage.records`），支持分页查询、按组统计与去重过滤并接入备份与恢复；NextFlux 同步升级至原生索引查询架构，取消常驻缓存 Worker 与整表内存镜像，显著降低双进程内存占用。
