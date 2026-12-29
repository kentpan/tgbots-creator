-- ============================================================================
-- tgbots-creator v4.0.9 版本化升级（SQLite / Cloudflare D1 共用）
-- ----------------------------------------------------------------------------
-- 1. v4.0.8 全部升级内容并入（规则 11/12：未发布的升级合并为单文件，原
--    sql-upgrade-v4.0.8.sql 已删除）：内置指令字典 /empty、用户反馈两表、权限、角色授权、
--    后台菜单（守卫式插入 / CREATE IF NOT EXISTS，已存在零写入）
-- 2. v4.0.9 用户反馈工单新增列：bot_name（接收工单的机器人名称）、phone（用户手机号，能获取到时）。
--    工单表按 v4.0.8 结构建表后统一以裸 ALTER 补列（新建库与既有库逐字执行本文件均可通过；
--    SQLite 无 ADD COLUMN IF NOT EXISTS：D1 侧由部署工作流 scripts/d1-upgrade-filter.mjs
--    剔除远端已存在的列后再执行，本地 SQLite 由应用启动时的列探测补齐，不重复执行 ALTER）
-- ============================================================================

-- 1. 内置指令字典补缺：/empty（无指令菜单）
INSERT OR IGNORE INTO bot_commands (type, name, description, intro, enabled, sort_order, created_time, updated_time)
VALUES ('builtin', 'empty', '无指令菜单', '官方指令，选择后无任何指令菜单列表，包括 /start 启动机器人。', 1, 34, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- 2. 用户反馈（客服支持工单）
CREATE TABLE IF NOT EXISTS "feedback_tickets" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL,
  "user_id" BIGINT NOT NULL,
  "chat_id" BIGINT NOT NULL,
  "username" TEXT,
  "first_name" TEXT,
  "content_type" TEXT NOT NULL DEFAULT 'text',
  "text" TEXT,
  "file_id" TEXT,
  "message_id" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'open',
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_feedback_tickets_bot_status" ON "feedback_tickets"("bot_id", "status", "id" DESC);
CREATE INDEX IF NOT EXISTS "idx_feedback_tickets_user" ON "feedback_tickets"("bot_id", "user_id", "id" DESC);

CREATE TABLE IF NOT EXISTS "feedback_replies" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "ticket_id" INTEGER NOT NULL,
  "from_admin" INTEGER NOT NULL DEFAULT 1,
  "admin_id" INTEGER,
  "admin_username" TEXT,
  "content_type" TEXT NOT NULL DEFAULT 'text',
  "text" TEXT NOT NULL DEFAULT '',
  "file_id" TEXT,
  "message_id" INTEGER,
  "delivery_error" TEXT,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_feedback_replies_ticket" ON "feedback_replies"("ticket_id", "id");

-- 3. 权限种子（守卫式：code 不存在才插入）
INSERT OR IGNORE INTO permissions (id, code, name, description, sort_order)
SELECT 900000041, 'feedback:view', '查看用户反馈', '浏览各机器人客服支持工单及往来记录', 29
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'feedback:view');
INSERT OR IGNORE INTO permissions (id, code, name, description, sort_order)
SELECT 900000042, 'feedback:manage', '处理用户反馈', '回复、关闭与删除客服支持工单', 30
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'feedback:manage');

-- 4. 角色授权（INSERT OR IGNORE：主键 (role_id, permission_id) 已存在零写入）
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'super_admin' AND p.code IN ('feedback:view', 'feedback:manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'operator' AND p.code = 'feedback:view';

-- 5. 后台菜单：「机器人」分组下「用户反馈」
INSERT INTO menus (id, parent_id, title, path, icon, sort_order, visible, permission_code, status, created_time, updated_time)
SELECT 900000040, parent.id, '用户反馈', '/admin/feedback', '💬', 7, 1, 'feedback:view', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM menus parent
WHERE parent.title = '机器人' AND parent.parent_id = 0
  AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/admin/feedback');

-- 6. v4.0.9 工单新增列：接收机器人名称与用户手机号（远端已存在时由工作流过滤）
ALTER TABLE "feedback_tickets" ADD COLUMN "bot_name" TEXT;
ALTER TABLE "feedback_tickets" ADD COLUMN "phone" TEXT;
