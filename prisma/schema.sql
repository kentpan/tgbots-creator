-- TGuard (bot-groups) SQLite schema export
-- Compatible with node:sqlite (Node runtime) and Cloudflare D1 (Workers runtime)
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;
CREATE TABLE "join_requests" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" BIGINT NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "username" TEXT,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "verification_token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "request_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_time" DATETIME,
    "admin_id" BIGINT,
    "verification_completed" BOOLEAN NOT NULL DEFAULT false,
    "request_type" TEXT NOT NULL DEFAULT 'telegram'
);
CREATE TABLE "verification_sessions" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "token" TEXT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "captcha_completed" BOOLEAN NOT NULL DEFAULT false,
    "captcha_response" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_time" DATETIME,
    "expires_at" DATETIME NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'captcha',
    "attempts" INTEGER NOT NULL DEFAULT 0
, expected_code TEXT, "prompt_message_id" INTEGER, channel, group_message_id, option_codes, method_id INTEGER, max_attempts INTEGER);
CREATE TABLE "user_stats" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" BIGINT NOT NULL,
    "total_requests" INTEGER NOT NULL DEFAULT 0,
    "successful_verifications" INTEGER NOT NULL DEFAULT 0,
    "failed_verifications" INTEGER NOT NULL DEFAULT 0,
    "last_verification_time" DATETIME,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "roles" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_builtin" BOOLEAN NOT NULL DEFAULT false,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "permissions" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE "role_permissions" (
    "role_id" INTEGER NOT NULL,
    "permission_id" INTEGER NOT NULL,
    PRIMARY KEY ("role_id", "permission_id")
);
CREATE TABLE "admin_users" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "display_name" TEXT,
    "role_id" INTEGER NOT NULL DEFAULT 2,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_time" DATETIME
);
CREATE TABLE "admin_sessions" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" INTEGER NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "menus" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "parent_id" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "icon" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "permission_code" TEXT,
    "status" INTEGER NOT NULL DEFAULT 1,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "group_settings" (
    "chat_id" BIGINT NOT NULL PRIMARY KEY,
    "chat_title" TEXT,
    "method" TEXT NOT NULL DEFAULT 'captcha',
    "method_id" INTEGER,
    "timeout_seconds" INTEGER NOT NULL DEFAULT 300,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "prompt_text" TEXT NOT NULL DEFAULT '🔐 请回复本消息并输入验证码完成验证',
    "success_text" TEXT NOT NULL DEFAULT '✅ 验证成功，欢迎加入！',
    "failure_text" TEXT NOT NULL DEFAULT '❌ 验证码错误，请重试。',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
, "privacy_mode" BOOLEAN NOT NULL DEFAULT true, require_approval BOOLEAN NOT NULL DEFAULT false, "verification_channel" TEXT NOT NULL DEFAULT 'group', kick_direct_joins BOOLEAN NOT NULL DEFAULT false, "reply_code_in_group" BOOLEAN NOT NULL DEFAULT false, verify_channel, join_verify_bot_id INTEGER, join_verify_mode TEXT, join_verify_method_id INTEGER, chat_type TEXT);
CREATE TABLE "verification_methods" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'code_api',
    "config" TEXT NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "operation_logs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "admin_id" INTEGER,
    "admin_username" TEXT,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "detail" TEXT,
    "ip_address" TEXT,
    "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "bots" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "name" TEXT NOT NULL,
      "token" TEXT NOT NULL,
      "username" TEXT,
      "enabled" BOOLEAN NOT NULL DEFAULT true,
      "config" TEXT NOT NULL DEFAULT '{}',
      "menu_config" TEXT NOT NULL DEFAULT '{}',
      "menu_text" TEXT NOT NULL DEFAULT '📋 请使用下方菜单：',
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "developer_accounts" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "phone" TEXT NOT NULL,
      "api_id" TEXT NOT NULL,
      "api_hash" TEXT NOT NULL,
      "remark" TEXT,
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "group_bot_admins" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "bot_id" INTEGER NOT NULL,
      "chat_id" BIGINT NOT NULL,
      "rights" TEXT NOT NULL DEFAULT '{}',
      "status" TEXT NOT NULL DEFAULT 'active',
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "bot_commands" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "type" TEXT NOT NULL DEFAULT 'builtin',
      "name" TEXT NOT NULL,
      "description" TEXT NOT NULL DEFAULT '',
      "intro" TEXT NOT NULL DEFAULT '',
      "enabled" BOOLEAN NOT NULL DEFAULT true,
      "sort_order" INTEGER NOT NULL DEFAULT 0,
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    , bot_id INTEGER, group_id INTEGER);
CREATE TABLE xianyu_products (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  external_id TEXT,
  title TEXT NOT NULL,
  price TEXT,
  description TEXT,
  image_url TEXT,
  detail_json TEXT,
  source_url TEXT,
  raw_json TEXT,
  created_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE xianyu_delivery_logs (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  api_url TEXT NOT NULL,
  request_method TEXT NOT NULL DEFAULT 'POST',
  request_headers TEXT,
  request_body TEXT,
  response_status INTEGER,
  response_body TEXT,
  duration_ms INTEGER,
  verify_code TEXT,
  success BOOLEAN NOT NULL DEFAULT false,
  error TEXT,
  created_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE verify_codes (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  product_id INTEGER,
  order_no TEXT,
  status TEXT NOT NULL DEFAULT 'unused',
  used_by_user_id BIGINT,
  used_chat_id BIGINT,
  used_time DATETIME,
  expires_at DATETIME NOT NULL,
  created_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "ai_providers" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "name" TEXT NOT NULL,
      "base_url" TEXT NOT NULL,
      "api_key" TEXT NOT NULL DEFAULT '',
      "models_json" TEXT NOT NULL DEFAULT '[]',
      "selected_model" TEXT NOT NULL DEFAULT 'auto',
      "rate_limit_enabled" BOOLEAN NOT NULL DEFAULT false,
      "rate_limit_max" INTEGER NOT NULL DEFAULT 60,
      "rate_limit_window" INTEGER NOT NULL DEFAULT 60,
      "is_default" BOOLEAN NOT NULL DEFAULT false,
      "enabled" BOOLEAN NOT NULL DEFAULT true,
      "remark" TEXT NOT NULL DEFAULT '',
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "ai_usage_logs" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "provider_id" INTEGER,
      "provider_name" TEXT NOT NULL DEFAULT '',
      "model" TEXT NOT NULL DEFAULT '',
      "scene" TEXT NOT NULL DEFAULT 'chat',
      "bot_id" INTEGER,
      "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
      "completion_tokens" INTEGER NOT NULL DEFAULT 0,
      "total_tokens" INTEGER NOT NULL DEFAULT 0,
      "duration_ms" INTEGER NOT NULL DEFAULT 0,
      "success" BOOLEAN NOT NULL DEFAULT true,
      "error" TEXT,
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "bot_sessions" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "scope" TEXT NOT NULL DEFAULT 'session',
      "session_key" TEXT NOT NULL,
      "value" TEXT NOT NULL DEFAULT '{}',
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "invite_links" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER,
  "chat_id" BIGINT NOT NULL,
  "link" TEXT NOT NULL,
  "name" TEXT,
  "remark" TEXT,
  "creates_join_request" BOOLEAN NOT NULL DEFAULT false,
  "is_revoked" BOOLEAN NOT NULL DEFAULT false,
  "source" TEXT NOT NULL DEFAULT 'api',
  "expire_date" TEXT,
  "member_limit" INTEGER,
  "chat_is_private" INTEGER,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "chat_messages" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER,
  "chat_id" BIGINT NOT NULL,
  "message_id" INTEGER,
  "user_id" BIGINT,
  "username" TEXT,
  "first_name" TEXT,
  "from_bot" BOOLEAN NOT NULL DEFAULT false,
  "kind" TEXT NOT NULL DEFAULT 'message',
  "text" TEXT,
  "message_time" DATETIME,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "tgapi_unlocks" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "bot_id" INTEGER NOT NULL,
      "user_id" BIGINT NOT NULL,
      "username" TEXT,
      "mode" TEXT NOT NULL DEFAULT 'captcha',
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "deleted_time" DATETIME
    );
CREATE TABLE "tgapi_bot_users" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "bot_id" INTEGER NOT NULL,
      "user_id" BIGINT NOT NULL,
      "username" TEXT,
      "menu_message_id" INTEGER,
      "app_phone" TEXT,
      "app_id" TEXT,
      "app_hash" TEXT,
      "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE "tgapi_gate_bans" (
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
CREATE TABLE "api_logs" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "category" TEXT NOT NULL,
        "bot_id" TEXT,
        "bot_label" TEXT,
        "method" TEXT NOT NULL DEFAULT '',
        "ok" INTEGER NOT NULL DEFAULT 1,
        "status_code" INTEGER,
        "request_payload" TEXT,
        "response_body" TEXT,
        "error" TEXT,
        "duration_ms" INTEGER,
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
CREATE UNIQUE INDEX "admin_users_username_key" ON "admin_users"("username");
CREATE INDEX "api_logs_category_idx" ON "api_logs" ("category");
CREATE INDEX "api_logs_created_idx" ON "api_logs" ("created_time");
CREATE UNIQUE INDEX "bot_commands_type_name_key" ON "bot_commands"("type", "name");
CREATE UNIQUE INDEX "bot_sessions_scope_key" ON "bot_sessions"("scope", "session_key");
CREATE UNIQUE INDEX "chat_messages_chat_msg_key" ON "chat_messages"("chat_id", "bot_id", "message_id");
CREATE UNIQUE INDEX "group_bot_admins_bot_chat_key" ON "group_bot_admins"("bot_id", "chat_id");
CREATE INDEX "idx_admin_sessions_token_hash" ON "admin_sessions"("token_hash");
CREATE INDEX "idx_admin_sessions_user_id" ON "admin_sessions"("user_id");
CREATE INDEX "idx_ai_usage_created" ON "ai_usage_logs"("created_time");
CREATE INDEX "idx_ai_usage_provider" ON "ai_usage_logs"("provider_id");
CREATE INDEX idx_bots_token ON bots(token);
CREATE INDEX "idx_chat_messages_chat_id" ON "chat_messages"("chat_id", "id");
CREATE INDEX "idx_invite_links_bot_chat" ON "invite_links"("bot_id", "chat_id");
CREATE INDEX "idx_invite_links_chat" ON "invite_links"("chat_id");
CREATE INDEX "idx_join_requests_chat_id" ON "join_requests"("chat_id");
CREATE INDEX 'idx_join_requests_chat_status' ON 'join_requests'('chat_id', 'status');
CREATE INDEX 'idx_join_requests_request_time' ON 'join_requests'('request_time');
CREATE INDEX "idx_join_requests_request_type" ON "join_requests"("request_type");
CREATE INDEX "idx_join_requests_status" ON "join_requests"("status");
CREATE INDEX 'idx_join_requests_status_chat' ON 'join_requests'('status', 'chat_id');
CREATE INDEX "idx_join_requests_user_id" ON "join_requests"("user_id");
CREATE INDEX "idx_operation_logs_created_time" ON "operation_logs"("created_time");
CREATE INDEX "idx_tgapi_bot_users_bot" ON "tgapi_bot_users"("bot_id");
CREATE INDEX "idx_tgapi_unlocks_bot" ON "tgapi_unlocks"("bot_id");
CREATE INDEX 'idx_verification_sessions_created' ON 'verification_sessions'('created_time');
CREATE INDEX 'idx_verification_sessions_expires' ON 'verification_sessions'('expires_at');
CREATE INDEX 'idx_verification_sessions_user_chat' ON 'verification_sessions'('user_id', 'chat_id', 'captcha_completed');
CREATE INDEX 'idx_verification_sessions_user_completed' ON 'verification_sessions'('user_id', 'captcha_completed', 'created_time');
CREATE INDEX "idx_verification_sessions_user_id" ON "verification_sessions"("user_id");
CREATE INDEX idx_verify_codes_status ON verify_codes(status);
CREATE INDEX idx_xianyu_delivery_logs_product ON xianyu_delivery_logs(product_id);
CREATE INDEX idx_xianyu_products_created ON xianyu_products(created_time);
CREATE UNIQUE INDEX "invite_links_link_key" ON "invite_links"("link");
CREATE UNIQUE INDEX "join_requests_verification_token_key" ON "join_requests"("verification_token");
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");
CREATE UNIQUE INDEX "tgapi_bot_users_bot_user_key" ON "tgapi_bot_users"("bot_id", "user_id");
CREATE UNIQUE INDEX "tgapi_gate_bans_bot_user_key" ON "tgapi_gate_bans"("bot_id", "user_id");
CREATE UNIQUE INDEX "tgapi_unlocks_bot_user_key" ON "tgapi_unlocks"("bot_id", "user_id");
CREATE UNIQUE INDEX "user_stats_user_id_key" ON "user_stats"("user_id");
CREATE UNIQUE INDEX "verification_methods_name_key" ON "verification_methods"("name");
CREATE UNIQUE INDEX "verification_sessions_token_key" ON "verification_sessions"("token");
CREATE UNIQUE INDEX "verify_codes_code_key" ON "verify_codes"("code");
COMMIT;


-- v3.0.0 通用机器人模型配置（与 v3.0.0 增量迁移一致）
CREATE TABLE IF NOT EXISTS model_event_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER, name TEXT NOT NULL, source_type TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'private', chat_id TEXT, config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS model_triggers (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER, event_entry_id INTEGER, name TEXT NOT NULL, trigger_type TEXT NOT NULL, match_json TEXT NOT NULL DEFAULT '{}', workflow_id INTEGER, permission_ids_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS model_workflows (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER, name TEXT NOT NULL, description TEXT, nodes_json TEXT NOT NULL DEFAULT '[]', entry_node_id TEXT, permission_ids_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS model_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER, name TEXT NOT NULL, permission_type TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'private', config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS model_execution_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER, event_entry_id INTEGER, trigger_id INTEGER, workflow_id INTEGER, scope TEXT NOT NULL DEFAULT 'private', chat_id TEXT, user_id TEXT, status TEXT NOT NULL, current_node_id TEXT, input_json TEXT NOT NULL DEFAULT '{}', output_json TEXT NOT NULL DEFAULT '{}', error_text TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_model_events_bot ON model_event_entries(bot_id, enabled);
CREATE INDEX IF NOT EXISTS idx_model_triggers_event ON model_triggers(event_entry_id, enabled);
CREATE INDEX IF NOT EXISTS idx_model_triggers_type ON model_triggers(trigger_type, enabled);
CREATE INDEX IF NOT EXISTS idx_model_workflows_bot ON model_workflows(bot_id, enabled);
CREATE INDEX IF NOT EXISTS idx_model_permissions_bot ON model_permissions(bot_id, enabled);
CREATE INDEX IF NOT EXISTS idx_model_logs_created ON model_execution_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_model_logs_workflow ON model_execution_logs(workflow_id, created_at DESC);


-- v3.0.1 机器人工厂独立装配配置
CREATE TABLE IF NOT EXISTS bots_factory (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',bot_id INTEGER,config_json TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL DEFAULT 'draft',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_bots_factory_updated ON bots_factory(updated_at DESC,id DESC);


-- v3.0.6 群管家套件：签到积分（bot_points 聚合 + bot_checkins 每日签到流水）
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

-- v3.0.6 群管家套件：关键词自动回复（chat_id NULL = 机器人级全局规则）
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

-- v3.0.6 群管家套件：违规词防护（pattern 以 re: 前缀 = 正则，否则子串忽略大小写）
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

-- v4.0.2~v4.0.4 广告配置：只含广告本身数据（名称/内容/媒体/内嵌按钮/置顶/调度/发布时段/价格/佣金联盟）；
-- 发布账号与目标会话由机器人功能配置（bots.config.adBot）与机器人登记群组（group_bot_admins）提供
CREATE TABLE IF NOT EXISTS "ad_campaigns" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "title" TEXT NOT NULL,
  "content_type" TEXT NOT NULL DEFAULT 'text',
  "content_html" TEXT NOT NULL DEFAULT '',
  "media_json" TEXT NOT NULL DEFAULT '[]',
  "pin" INTEGER NOT NULL DEFAULT 0,
  "buttons_json" TEXT NOT NULL DEFAULT '[]',
  "schedule_mode" TEXT NOT NULL DEFAULT 'manual',
  "scheduled_at" TEXT,
  "interval_minutes" INTEGER,
  "next_run_at" TEXT,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "last_run_at" TEXT,
  "last_error" TEXT,
  "start_at" TEXT,
  "end_at" TEXT,
  "price" REAL,
  "alliance_enabled" INTEGER NOT NULL DEFAULT 0,
  "alliance_id" INTEGER,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_due" ON "ad_campaigns"("enabled", "next_run_at");

-- v4.0.2 广告配置：每个目标会话的发布/置顶结果流水（管理端可追溯、可取消置顶）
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

-- v4.0.3 佣金联盟：名称/图标/介绍/佣金（比例或固定）/结算说明（广告配置页维护）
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

-- v4.0.3 广告点击统计：发布时正文/文案 http(s) 链接改写为签名令牌跳转，
-- 点击先落库再 302（不采集用户 PII，仅广告 id 与目标 URL）
CREATE TABLE IF NOT EXISTS "ad_click_logs" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "campaign_id" INTEGER NOT NULL,
  "url" TEXT NOT NULL,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "idx_ad_click_logs_campaign" ON "ad_click_logs"("campaign_id", "created_time" DESC);

-- v4.0.3 外部发布 API Key：鉴权按 SHA-256 哈希比对；v4.0.5 起完整 Key 随 key_plain 存库
-- （支持管理后台随时完整显示 + 复制；旧版 Key 该列为 NULL）
CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL,
  "key_hash" TEXT NOT NULL,
  "key_plain" TEXT,
  "key_prefix" TEXT NOT NULL,
  "key_suffix" TEXT NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "last_used_at" TEXT,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_api_keys_hash" ON "api_keys"("key_hash");

-- v4.0.5 API Key 调用统计流水：外部发布接口每次调用一行（成败/状态码/响应时长/IP/摘要）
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

-- v4.0.8 用户反馈（客服支持工单）：用户通过机器人「客服支持 / 用户反馈」交互提交的工单
--（一条用户消息 = 一张工单；bot_id + user_id 维度隔离），客服在管理后台「机器人 → 用户反馈」回复
CREATE TABLE IF NOT EXISTS "feedback_tickets" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "bot_id" INTEGER NOT NULL,
  "user_id" BIGINT NOT NULL,
  "chat_id" BIGINT NOT NULL,
  "username" TEXT,
  "first_name" TEXT,
  "bot_name" TEXT,
  "phone" TEXT,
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

-- v4.0.8 工单往来记录：from_admin=1 客服在管理后台的回复（经机器人私聊送达用户），
-- from_admin=0 用户在机器人内追加的补充说明；送达结果（message_id / delivery_error）随行记录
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
