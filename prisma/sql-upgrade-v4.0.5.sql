-- ============================================================================
-- sql-upgrade-v4.0.5.sql — API Key 管理 v4.0.5 增量（完整 Key 存库 + 调用统计）
-- ----------------------------------------------------------------------------
-- 变更（用户要求）：
-- 1) api_keys 新增 key_plain 列 —— 完整 API Key 随行存储，支持管理后台随时
--    「完整显示 + 复制」（列表默认脱敏）；旧版 Key（v4.0.3/4.0.4 创建时仅存哈希）
--    该列为 NULL，管理页相应按钮禁用并提示。鉴权仍按 key_hash 比对不变。
-- 2) 新表 api_key_call_logs —— 外部发布接口每次调用的统计流水：
--    key_id / success（1=发布全部成功 0=其余含 400/404/5xx/部分失败）/
--    status_code（HTTP 状态码）/ latency_ms（响应时长）/ ip（调用方 IP）/
--    detail（结果摘要或错误信息）；点击展开的统计卡片与最近调用明细均从此表聚合。
--
-- 幂等：SQLite 无 ADD COLUMN IF NOT EXISTS，本文件照写裸 ALTER；
--   - D1 侧：部署工作流先拉线上 sqlite_master 经 scripts/d1-upgrade-filter.mjs
--     幂等过滤（远端已存在的列剔除 ADD COLUMN），重复执行零写入；
--   - 本地 SQLite 侧：应用层 ensureAdTables 列探测（AD_API_KEY_UPGRADE_COLUMNS）
--     幂等补齐；升级 Node 实例时按 prisma/README.md 规则 7 先执行本文件再上新代码。
-- 无权限/菜单/种子数据变更（apikeys 权限与「API Key 管理」菜单 v4.0.3 已就位）。
-- ============================================================================

ALTER TABLE "api_keys" ADD COLUMN "key_plain" TEXT;

-- v4.0.5 API Key 调用统计流水（每次外部接口调用一行）
CREATE TABLE IF NOT EXISTS "api_key_call_logs" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "key_id" INTEGER NOT NULL,
  "success" INTEGER NOT NULL DEFAULT 0,
  "status_code" INTEGER,
  "latency_ms" INTEGER,
  "ip" TEXT,
  "detail" TEXT,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_api_key_call_logs_key" ON "api_key_call_logs"("key_id", "created_time" DESC);
