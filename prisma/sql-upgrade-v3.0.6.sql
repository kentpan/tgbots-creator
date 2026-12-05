-- v3.0.6：群管家套件 —— 签到积分 / 关键词自动回复 / 违规词防护。
-- bot_points 按 (bot_id, chat_id, user_id) 唯一聚合积分与连续签到状态；
-- bot_checkins 按 (bot_id, chat_id, user_id, day) 唯一记录每日签到流水（幂等）；
-- bot_keywords / bot_badwords 的 chat_id 为 NULL 时表示机器人级全局规则。
-- 本文件为幂等 DDL（IF NOT EXISTS），可重复执行；部署工作流 d1-upgrade-filter 兼容。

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
