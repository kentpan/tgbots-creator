-- v3.0.6：群管家套件 —— 签到积分 / 关键词自动回复 / 违规词防护。
-- bot_points 按 (bot_id, chat_id, user_id) 唯一聚合积分与连续签到状态；
-- bot_checkins 按 (bot_id, chat_id, user_id, day) 唯一记录每日签到流水（幂等）；
-- bot_keywords / bot_badwords 的 chat_id 为 NULL 时表示机器人级全局规则。
-- 本文件幂等可重复执行：DDL 全部 IF NOT EXISTS，种子 upsert（ON CONFLICT DO UPDATE）；
-- 部署工作流 d1-upgrade-filter 兼容。

CREATE TABLE IF NOT EXISTS "bot_points" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL DEFAULT 0,
  "chat_id" BIGINT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "username" TEXT,
  "first_name" TEXT,
  "points" INTEGER NOT NULL DEFAULT 0,
  "streak" INTEGER NOT NULL DEFAULT 0,
  "best_streak" INTEGER NOT NULL DEFAULT 0,
  "last_day" TEXT,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE("bot_id", "chat_id", "user_id")
);
CREATE TABLE IF NOT EXISTS "bot_checkins" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL DEFAULT 0,
  "chat_id" BIGINT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "day" TEXT NOT NULL,
  "points_awarded" INTEGER NOT NULL DEFAULT 0,
  "consecutive" INTEGER NOT NULL DEFAULT 1,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE("bot_id", "chat_id", "user_id", "day")
);
CREATE INDEX IF NOT EXISTS "idx_bot_points_rank" ON "bot_points"("bot_id", "chat_id", "points" DESC);
CREATE TABLE IF NOT EXISTS "bot_keywords" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL DEFAULT 0,
  "chat_id" BIGINT,
  "keyword" TEXT NOT NULL,
  "match_type" TEXT NOT NULL DEFAULT 'contains',
  "reply_text" TEXT NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_bot_keywords_bot" ON "bot_keywords"("bot_id", "enabled");
CREATE TABLE IF NOT EXISTS "bot_badwords" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL DEFAULT 0,
  "chat_id" BIGINT,
  "pattern" TEXT NOT NULL,
  "note" TEXT,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_bot_badwords_bot" ON "bot_badwords"("bot_id", "enabled");

-- v3.0.6 群管家套件：bot_commands 内置指令种子补缺（23 条 → 33 条）。
-- 线上 bot_commands 已有数据 → "Migrate D1 schema" 空表补缺永不触碰；
-- 种子必须走本版本化迁移（ON CONFLICT 幂等，重复执行安全，已有指令不受影响）。
INSERT INTO "bot_commands" ("type", "name", "description", "intro", "enabled", "sort_order", "created_time", "updated_time")
VALUES
  ('builtin', 'checkin', '每日签到', '群管家签到积分指令。在群组中每日签到获得基础积分，连续签到叠加奖励分（北京时间为签到日界），同一自然日重复签到幂等提示。需在机器人「功能配置」开启签到积分面板。', 1, 24, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'points', '查询积分', '群管家签到积分指令。查询当前群组内自己的总积分、连续签到天数、最佳连续天数与最近签到日期。需开启签到积分面板。', 1, 25, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'rank', '积分排行', '群管家签到积分指令。展示当前群组积分 Top 10（前三名带奖牌标记），按积分降序。需开启签到积分面板。', 1, 26, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'addpoints', '调整积分（管理员）', '群管家签到积分管理指令。回复目标用户的消息使用 /addpoints 50 加分或 /addpoints -10 扣分（总分下限 0）。权限为平台管理员或 Telegram 群管理员。', 1, 27, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'addkw', '添加关键词规则（管理员）', '群管家关键词自动回复管理指令。用法 /addkw [exact|contains|regex] 关键词 | 回复文本，回复文本支持 {{name}}/{{id}}/{{chat}} 变量。需开启关键词自动回复面板。', 1, 28, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'delkw', '删除关键词规则（管理员）', '群管家关键词自动回复管理指令。/delkw 关键词 或 /delkw #规则ID 删除本群规则（/listkw 可查看）。', 1, 29, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'listkw', '查看关键词规则', '群管家关键词自动回复管理指令。列出本群全部关键词规则（含匹配方式与全局规则标记），删除用法见文末提示。', 1, 30, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'addbad', '添加违规词（管理员）', '群管家违规词防护管理指令。/addbad 违规词 [备注] 添加子串匹配规则；以 re: 前缀书写正则（如 re:(加|卖)微[信药]）。命中后按面板配置删除/警告消息。', 1, 31, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'delbad', '删除违规词（管理员）', '群管家违规词防护管理指令。/delbad 违规词 或 /delbad #ID 删除本群违规词（/listbad 可查看）。', 1, 32, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('builtin', 'listbad', '查看违规词', '群管家违规词防护管理指令。列出本群全部违规词（含正则标记与全局规则标记），删除用法见文末提示。', 1, 33, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT("type", "name") DO UPDATE SET
  "description" = excluded."description",
  "intro" = excluded."intro",
  "sort_order" = excluded."sort_order",
  "updated_time" = excluded."updated_time";
