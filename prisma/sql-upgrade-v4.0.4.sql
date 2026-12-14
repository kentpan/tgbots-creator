-- ============================================================================
-- sql-upgrade-v4.0.4.sql — 广告配置 v4.0.4 增量（合并 v4.0.0~v4.0.4 全部升级，
-- SQLite / Cloudflare D1 共用）
-- ----------------------------------------------------------------------------
-- 合并（2026-12-15）：应要求将 sql-upgrade-v4.0.0.sql / v4.0.1.sql / v4.0.2.sql /
-- v4.0.3.sql 的全部升级并入本文件，并删除上述四个文件。合并后本文件自包含：
-- 任意 <=v3.0.6 旧库、或已应用 v4.0.0~v4.0.3 任一版本的库，均可只执行本文件
-- 一步无损升到 v4.0.4 目标结构（与 prisma/schema.sql 列集合一致）。
--
-- 合并规则（沿用 v3.0.0 → v3.0.1 并入先例）：
-- ① 建表基底取 v4.0.2 终态结构。v4.0.0/4.0.1 的旧结构建表语句不并入：旧结构已被
--   v4.0.2 废弃，对已应用旧结构的库 CREATE IF NOT EXISTS 本就是 no-op，其结构收敛
--   由应用层 ensureAdTables 列探测「数据保留重建」承载（纯 SQL 无法对两种结构
--   同时幂等）；若并入旧结构 CREATE 反而会使全新库先建出旧表、后续终态 CREATE 被
--   IF NOT EXISTS 跳过，违背自包含目标。
-- ② v4.0.1 的权限/菜单更名 UPDATE 保留：收敛 v4.0.0 已插入的「广告机器人」旧名
--   （菜单更名 WHERE title='广告机器人' 守卫，用户自定义改名不覆盖；已是新名时零写入）。
-- ③ v4.0.3 的 5 列与 v4.0.4 的 buttons_json 照写裸 ALTER（SQLite 无 ADD COLUMN
--   IF NOT EXISTS）：D1 侧由部署工作流先拉远端 sqlite_master 经
--   scripts/d1-upgrade-filter.mjs 幂等过滤（远端已存在的列剔除 ADD COLUMN）；
--   本地 SQLite 由应用层 ensureAdTables 列探测（AD_CAMPAIGNS_UPGRADE_COLUMNS）
--   幂等补齐；全新库顺序执行「建表 → ALTER」即得全部列（ALTER 追加列尾为 SQLite
--   固定行为，schema.sql 列位置只约束新建表）。
-- ④ 种子数据全部守卫式 INSERT OR IGNORE（+ EXISTS 守卫），重复执行零写入。
-- ⑤ 不包含任何 Token、密码、会话等敏感数据。
--
-- == v4.0.0 + v4.0.1 + v4.0.2 部分：广告域两表 + ads 权限/菜单种子 ===============

-- v4.0.2 广告配置：广告本身数据（名称/内容类型/富文本/媒体/置顶/调度）
CREATE TABLE IF NOT EXISTS "ad_campaigns" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "title" TEXT NOT NULL,
  "content_type" TEXT NOT NULL DEFAULT 'text',
  "content_html" TEXT NOT NULL DEFAULT '',
  "media_json" TEXT NOT NULL DEFAULT '[]',
  "pin" INTEGER NOT NULL DEFAULT 0,
  "schedule_mode" TEXT NOT NULL DEFAULT 'manual',
  "scheduled_at" TEXT,
  "interval_minutes" INTEGER,
  "next_run_at" TEXT,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "last_run_at" TEXT,
  "last_error" TEXT,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_due" ON "ad_campaigns"("enabled", "next_run_at");

-- v4.0.0~v4.0.2 广告配置：每个目标会话的发布/置顶结果流水（三版结构同构）
CREATE TABLE IF NOT EXISTS "ad_publish_logs" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "campaign_id" INTEGER NOT NULL,
  "chat_id" TEXT NOT NULL,
  "chat_title" TEXT,
  "message_id" INTEGER,
  "pinned" BOOLEAN NOT NULL DEFAULT 0,
  "unpinned_at" DATETIME,
  "status" TEXT NOT NULL,
  "error_text" TEXT,
  "published_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_ad_publish_logs_campaign" ON "ad_publish_logs"("campaign_id", "published_at" DESC);

-- 权限种子：使用保留高位 ID，避免与线上自增 ID 冲突；仅在对应父级权限已存在时插入。
-- （v4.0.0 首建 ads:view/ads:manage；名称自 v4.0.1 起统一为「广告配置」）
INSERT OR IGNORE INTO permissions(id, code, name, description, sort_order)
  SELECT 900000011, 'ads:view', '查看广告配置', '浏览广告投放配置、定时计划与发布记录', 27
  WHERE EXISTS (SELECT 1 FROM permissions WHERE code = 'bots:view');
INSERT OR IGNORE INTO permissions(id, code, name, description, sort_order)
  SELECT 900000012, 'ads:manage', '管理广告配置', '创建编辑广告配置、手动发布、取消置顶与删除', 28
  WHERE EXISTS (SELECT 1 FROM permissions WHERE code = 'bots:manage');

-- v4.0.1 收敛：v4.0.0 已创建的权限同步更名为「广告配置」
UPDATE permissions SET name = '查看广告配置' WHERE code = 'ads:view';
UPDATE permissions SET name = '管理广告配置' WHERE code = 'ads:manage';

-- 角色授权：超级管理员获得 ads:view + ads:manage；运营角色仅获得只读 ads:view。
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
  SELECT r.id, 900000011 FROM roles r
  WHERE r.code IN ('super_admin', 'operator')
    AND EXISTS (SELECT 1 FROM permissions WHERE id = 900000011);
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
  SELECT r.id, 900000012 FROM roles r
  WHERE r.code = 'super_admin'
    AND EXISTS (SELECT 1 FROM permissions WHERE id = 900000012);

-- 菜单种子：挂在「机器人」分组下（父级按标题+根级定位，用户改名/移动时不强行重建）；
-- 标题自 v4.0.1 起为「广告配置」
INSERT OR IGNORE INTO menus(id, parent_id, title, path, icon, sort_order, visible, permission_code, status, created_time, updated_time)
  SELECT 900000010, m.id, '广告配置', '/admin/ads', '📣', 6, 1, 'ads:view', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM menus m
  WHERE m.title = '机器人' AND m.parent_id = 0
    AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/admin/ads');

-- v4.0.1 收敛：v4.0.0 已插入的「广告机器人」菜单同步更名为「广告配置」
-- （用户自定义改名不覆盖）
UPDATE menus SET title = '广告配置', updated_time = CURRENT_TIMESTAMP
  WHERE path = '/admin/ads' AND title = '广告机器人';

-- == v4.0.3 部分：发布时段/价格/佣金联盟/点击统计/外部发布 API ====================

-- ad_campaigns 新增发布时段与计费、佣金联盟字段（裸 ALTER，幂等由 filter/ensureAdTables 承担）
ALTER TABLE "ad_campaigns" ADD COLUMN "start_at" TEXT;
ALTER TABLE "ad_campaigns" ADD COLUMN "end_at" TEXT;
ALTER TABLE "ad_campaigns" ADD COLUMN "price" REAL;
ALTER TABLE "ad_campaigns" ADD COLUMN "alliance_enabled" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ad_campaigns" ADD COLUMN "alliance_id" INTEGER;

-- 佣金联盟表（名称/图标/介绍/佣金类型 rate|fixed/佣金值/结算说明）
CREATE TABLE IF NOT EXISTS "ad_alliances" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL,
  "icon_key" TEXT NOT NULL DEFAULT '',
  "description" TEXT NOT NULL DEFAULT '',
  "commission_type" TEXT NOT NULL DEFAULT 'rate',
  "commission_value" REAL NOT NULL DEFAULT 0,
  "settlement_info" TEXT NOT NULL DEFAULT '',
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 广告点击统计表（发布时正文/文案 http(s) 链接改写为签名令牌跳转，点击先落库再 302；
-- 不采集任何用户 PII，仅广告 id 与目标 URL）
CREATE TABLE IF NOT EXISTS "ad_click_logs" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "campaign_id" INTEGER NOT NULL,
  "url" TEXT NOT NULL,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_ad_click_logs_campaign" ON "ad_click_logs"("campaign_id", "created_time" DESC);

-- 外部发布 API Key 表（POST /api/external/ads/publish，Bearer apikey 鉴权；
-- 完整 Key 仅创建时返回一次，库内只存 SHA-256 哈希）
CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL,
  "key_hash" TEXT NOT NULL,
  "key_prefix" TEXT NOT NULL,
  "key_suffix" TEXT NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "last_used_at" TEXT,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_api_keys_hash" ON "api_keys"("key_hash");

-- apikeys 权限种子（自包含守卫式插入；全新库由 db-init 负责种子，此处 EXISTS 守卫跳过）
INSERT OR IGNORE INTO permissions(id, code, name, description, sort_order)
  SELECT 900000013, 'apikeys:view', '查看API Key', '浏览外部发布接口的调用凭据', 27
  WHERE EXISTS (SELECT 1 FROM permissions WHERE code = 'bots:view');
INSERT OR IGNORE INTO permissions(id, code, name, description, sort_order)
  SELECT 900000014, 'apikeys:manage', '管理API Key', '创建、停用与删除外部发布接口调用凭据', 28
  WHERE EXISTS (SELECT 1 FROM permissions WHERE code = 'bots:manage');

-- 角色授权：super_admin 独享（外部发布凭据属高危操作，operator 不默认授予）
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
  SELECT r.id, 900000013 FROM roles r
  WHERE r.code = 'super_admin'
    AND EXISTS (SELECT 1 FROM permissions WHERE id = 900000013);
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
  SELECT r.id, 900000014 FROM roles r
  WHERE r.code = 'super_admin'
    AND EXISTS (SELECT 1 FROM permissions WHERE id = 900000014);

-- 「API Key 管理」菜单（/admin/api-keys，置于「系统设置」之后）：
-- 先把 parent_id=0 且 sort_order>=10 的顶级菜单顺移 +1 腾位，再以 sort 10 插入；
-- 位移与插入均以 /admin/api-keys 不存在为守卫（同周期生效，重复执行零写入）
UPDATE menus SET sort_order = sort_order + 1
  WHERE parent_id = 0 AND sort_order >= 10
    AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/admin/api-keys');
INSERT OR IGNORE INTO menus(id, parent_id, title, path, icon, sort_order, visible, permission_code, status, created_time, updated_time)
  SELECT 900000011, 0, 'API Key 管理', '/admin/api-keys', '🔑', 10, 1, 'apikeys:view', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  WHERE NOT EXISTS (SELECT 1 FROM menus WHERE path = '/admin/api-keys');

-- == v4.0.4 部分：内嵌按钮回归 ad 级 ============================================
-- ad_campaigns 新增 buttons_json（v4.0.0/v4.0.1 曾有同名列承载机器人级内嵌按钮，
-- v4.0.2 重构移除；本版按新需求回归 ad 级 —— 按钮属于广告消息本身，语义为 URL 型
-- InlineKeyboard 行列结构 [[{text,url},…],…]：纯文字与单件媒体消息经
-- reply_markup 携带；相册（≥2 件媒体）由 Bot API 限制不携带、保存侧校验拦截）。
ALTER TABLE "ad_campaigns" ADD COLUMN "buttons_json" TEXT NOT NULL DEFAULT '[]';
