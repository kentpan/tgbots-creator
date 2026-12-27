-- v4.0.6：TGAPI 门禁风控台账（连续 3 次验证失败 → 封禁 30 分钟）。
-- 无定时任务：过期状态为懒判定 —— 用户再次验证时 / 管理后台打开解锁用户列表时
-- 将 status='active' 且 banned_until 已过期的行置为 'expired'。
-- fail_count：连续核验失败计数（成功验证即清行；触发封禁后不再累计，封禁到期/解除后重新计 1）。
-- banned_until：UTC ISO（dateText 同口径）；NULL=未封禁（仅累计中）。
-- banned_at：封禁触发时间（UTC ISO，管理后台展示用）。
-- status：active=风控中 / expired=已过期（懒判定改写）/ lifted=管理员解除。
CREATE TABLE IF NOT EXISTS "tgapi_gate_bans" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL,
  "user_id" BIGINT NOT NULL,
  "username" TEXT,
  "fail_count" INTEGER NOT NULL DEFAULT 0,
  "banned_until" TEXT,
  "banned_at" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "tgapi_gate_bans_bot_user_key" ON "tgapi_gate_bans"("bot_id", "user_id");
