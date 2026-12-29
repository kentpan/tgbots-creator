# SQLite / Cloudflare D1 数据库迁移规范

本项目使用 SQLite（Node/本地运行）与 Cloudflare D1（线上 Edge 运行）。两者共享
`prisma/schema.sql` 作为当前目标结构定义；`prisma/` 目录不代表项目使用 Prisma Client。

## 版本化迁移规则（强制）

1. **每次发版先比较 schema。** 对比上一发布版本与本次 `prisma/schema.sql`、实际 SQLite
   `sqlite_master` 和 D1 目标结构。只要表、列、索引、触发器或视图发生新增、修改、删除，
   必须创建 `prisma/sql-upgrade-v<版本号>.sql`，其中版本号必须与 `package.json` 完全一致。
2. **无结构变化不创建空文件。** 仅业务代码、配置 JSON 或查询逻辑变化，不属于 schema 迁移。
3. **迁移文件只写增量。** 不得用全量 dump 覆盖线上数据。新增对象优先使用
   `IF NOT EXISTS`；数据更新使用明确的 `WHERE` 条件；迁移可能重跑时必须幂等。
   注：SQLite 无 `ADD COLUMN IF NOT EXISTS`，裸 `ALTER TABLE ... ADD COLUMN` 无法在
   SQL 文件内自幂等 —— D1 侧的幂等由部署工作流保证（见规则 6），本地 SQLite 侧由
   应用层 `ensureAppSchema` 列探测保证，迁移文件本身照写裸 ALTER 即可。
4. **SQLite 与 D1 兼容。** 迁移 SQL 应使用两端共同支持的 SQLite SQL 子集。若某项操作两端
   不兼容，必须拆分并在工作流/本地迁移器中明确区分执行，不得静默跳过。
5. **破坏性变更先迁数据。** 删除/重命名列或表前，先新增目标结构、复制并校验数据、更新
   读写代码，确认回滚/备份策略后再清理旧结构。禁止直接删除仍有业务数据的字段。
6. **部署固定检测。** `.github/workflows/pages-deploy.yml` 根据 `package.json.version` 检测
   `prisma/sql-upgrade-v<版本号>.sql`：存在则先拉取线上 D1 `sqlite_master`，经
   `scripts/d1-upgrade-filter.mjs` 幂等过滤（CREATE 归一 `IF NOT EXISTS`、远端已存在的
   列剔除 `ADD COLUMN`、剥离 `PRAGMA`/事务包裹）后只执行真实增量；全部就位则零写入。
   不存在则跳过。迁移执行失败必须使部署失败，不得继续发布半迁移版本。重跑安全：
   线上列可能已被运行时 `ensureAppSchema` 或上次部署提前补齐，工作流不得假设
   "迁移只执行一次"。
7. **本地 SQLite 同步执行。** 发布/升级到 Node SQLite 实例时，必须在应用新代码前应用同一
   版本迁移脚本；不得只更新 D1 而遗漏本地 SQLite。执行后核对 `sqlite_master` 和关键数据行数。
8. **发版记录。** 每次 schema 变更在本文件追加版本、变更摘要、数据迁移说明和验证结果；
   无 schema 变更时记录“无 schema 变更”。
9. **测试要求。** 至少在旧版 SQLite 数据副本上测试迁移、重复执行测试（如声明幂等）、
   `PRAGMA integrity_check`、关键表行数/约束校验；D1 部署后检查结构与关键查询。
10. **敏感数据保护。** `sql-upgrade-v*.sql` 只能包含结构/必要的非敏感字典数据迁移，
    严禁写入 Token、密码、API Key、用户会话或真实用户个人数据。通用公开源码包不得携带
    生产 SQLite/全量 SQL dump；只有明确交付给数据所有者的私有升级包才可包含其数据库，
    且必须限制分发范围并提醒收件人按敏感备份保管。
11. **未发布的升级合并为单文件。** 生成 `sql-upgrade-v<版本号>.sql` 前先检测项目已提交版本：
    若已提交版本尚未包含上一次的升级 SQL（即上一次升级尚未发布），不得生成多个 upgrade
    文件，须把所有尚未发布的升级内容合并进同一个 `sql-upgrade-v<当前版本号>.sql`（并删除
    中间版本文件），版本号与 `package.json` 保持一致。合并动作本身无需再次升级版本号或
    另建 upgrade SQL；合并后的整文件仍须满足规则 3 的幂等要求。
12. **生成前检查未提交改动中的 upgrade SQL。** 生成 `sql-upgrade-v<版本号>.sql` 前必须先检查
    当前代码是否有未提交改动，并确认未提交改动中是否包含 `sql-upgrade-v*.sql`；若存在未提交的
    upgrade SQL，必须将其内容合并进最新版本号的新 upgrade SQL 中并删除旧的 upgrade SQL，
    不得让多个未提交/未发布的 upgrade 文件并存。规则 11 与规则 12 须一并执行；合并动作本身
    无需再次升级版本号或另建 upgrade SQL，合并后的整文件仍须满足规则 3 的幂等要求。

## 发版记录

## v2.3.3

- Schema：无结构变更；仅增加机器人 `/start` 欢迎文案的 `bots.config` JSON 配置字段。
- 数据迁移：无需 SQL；历史机器人缺少 `welcomeText` 时继续使用默认文案。
- 验证：配置读取采用可选字段回退，不增加 D1 读写或新增列。

## v2.3.3（继续迭代记录）

- Schema：无结构变更；本轮仅调整管理端编辑器布局、键盘编辑器状态同步及仿真屏组件边界。
- 数据迁移：无；不创建 `sql-upgrade-v2.3.3.sql` 空文件。
- 验证：对本轮修改的 TSX 文件执行 TypeScript `transpileModule` 语法诊断；完整 `tsc --noEmit` 因当前工作目录 `node_modules/@types` 安装不完整而无法完成，`npm ci` 在依赖下载阶段超时。
- 代码清理：移除已无引用的旧版 `TgApiMenuSimulator` 重复仿真实现；统一使用管理弹窗共用的 `TgSimulator` 与 `useDesignerSimChat` 状态机，避免维护两套不一致的 TGAPI 仿真流程。


## v2.3.5

- Schema：`group_settings` 新增 `join_verify_mode` 与 `join_verify_method_id`，将申请处理方式和验证方式绑定到群组。
- 数据迁移：两列新增时保持 NULL；历史群组在显式保存群组策略前继续兼容读取旧机器人级策略。关闭「新成员审核」不会清空这两列。
- 迁移文件：`prisma/sql-upgrade-v2.3.5.sql`，SQLite 与 D1 共用。
- 验证：本地 SQLite 副本执行迁移、重复执行预期报 duplicate column（工作流只执行一次）；应用层运行时 `ensureAppSchema` 使用列探测确保幂等补齐。
- 事故修正（2026-11-14）：上条"工作流只执行一次"的假设不成立 —— 线上 `join_verify_mode` 已被运行时 `ensureAppSchema` 补齐，CI 重跑时整文件盲目执行报 `duplicate column name: join_verify_mode` 部署失败。修复：部署工作流改为先拉远端 `sqlite_master`，经 `scripts/d1-upgrade-filter.mjs` 幂等过滤后只执行真实增量（列已存在则剔除对应 ADD COLUMN），重复执行安全；迁移文件本身不变。

## v3.0.0

- Schema：新增独立通用机器人模型配置模块五表 `model_event_entries` / `model_triggers` / `model_workflows` / `model_permissions` / `model_execution_logs` 及 7 个配套索引；`schema.sql` 同步追加。
- 数据迁移：保留高位 ID（900000001/900000002）插入 `permissions` 两条 `model-config:*` 权限、`menus` 六条菜单，并按 `bots:view` / `bots:manage` 现有授权复制 `role_permissions`；全部为守卫式 `INSERT OR IGNORE` + `WHERE EXISTS`，无既有数据改动。
- 迁移文件：`prisma/sql-upgrade-v3.0.0.sql`（**2026-11-14 已并入 v3.0.1 并删除**，见下）。

## v3.0.1

- Schema：新增机器人工厂独立装配配置表 `bots_factory` 及索引 `idx_bots_factory_updated`；`schema.sql` 同步追加。
- 数据迁移：`menus` 新增"机器人工厂"菜单（id=900000007，父级为 v3.0.0 的"模型配置" 900000001）；守卫式插入，父菜单缺失时跳过。
- 迁移文件合并（2026-11-14）：`package.json` 版本为 3.0.1，工作流固定只检测 `sql-upgrade-v3.0.1.sql`；v3.0.1 菜单插入依赖 v3.0.0 创建的父菜单，若线上 D1 从未成功应用 v3.0.0 会静默丢数据。故将 v3.0.0 全部内容并入 `sql-upgrade-v3.0.1.sql`（一个文件从任意 ≥v2.3.5 旧库无损升到 3.0.1），并删除 `sql-upgrade-v3.0.0.sql`。合并文件整文件幂等：`CREATE` 全部 `IF NOT EXISTS`、种子全部守卫式 `INSERT OR IGNORE`，重跑不产生重复行。
- 验证：干净库（`schema.sql` 基线）应用两次 → 表/索引全部就位、无重复、`PRAGMA integrity_check` ok；带 `bots:view`/`bots:manage` 基线种子的库应用 → `model-config:*` 权限 2 条、菜单 7 条、角色授权映射 2 条，第四次复跑行数不变；六张新表列集合与 `schema.sql` 目标结构逐列一致。另发现并修复本地 `prisma/bot-groups.db` schema 损坏（主库文件与 WAL 时间戳不匹配致 `malformed database schema`），经 `.recover` 重建后应用本迁移，integrity ok。
- 追加（2026-11-15，v3.0.2 功能迭代并入本文件）：`invite_links` 新增 `remark TEXT`（邀请链接渠道备注，管理端「创建邀请链接」入口填写）；`schema.sql` 同步、`ensureAppSchema` 运行时列探测兜底；三段验证文案（prompt/success/failure）改为 tri-state 语义（NULL=未配置回落默认 / 空串=显式不发送）。

## v3.0.5

- Schema：`tgapi_unlocks` 新增 `deleted_time DATETIME`（NULL=解锁有效；非 NULL=已消费/已撤销时间），解锁台账改为逻辑删除，物理保留全部历史行。
- 数据迁移：纯加列，无数据搬迁；存量行 `deleted_time` 为 NULL，语义与旧行为（有效解锁）一致。
- 迁移文件：`prisma/sql-upgrade-v3.0.5.sql`（裸 `ALTER TABLE ADD COLUMN`，D1 侧由部署工作流 `d1-upgrade-filter.mjs` 幂等过滤，本地 SQLite 由 `ensureAppSchema` 列探测兜底），`schema.sql` 同步。
- 行为变化：`consumeTgApiUnlock`（申请成功消费）与 `deleteTgApiUnlock`（管理员撤销）由物理 `DELETE` 改为标记 `deleted_time`；`getTgApiUnlock` 只命中 `deleted_time IS NULL` 的有效行；`saveTgApiUnlock` upsert 再次解锁时重置 `deleted_time=NULL` 重新激活同一行（bot+user 唯一索引不变）；管理端解锁台账面板新增「状态」列并展示历史行（已失效行不提供撤销按钮）。
- 验证：本地 SQLite 旧结构副本执行迁移脚本，重复执行报 duplicate column（预期，工作流/ensureAppSchema 保证幂等）；`PRAGMA integrity_check` ok；消费/撤销/再解锁/查询过滤语义经 sqlite3 实测。

## v3.0.6

- Schema：新增群管家套件四表 `bot_points` / `bot_checkins` / `bot_keywords` / `bot_badwords` 及配套索引；`schema.sql` 同步；运行时 `ensureGroupOpsTables` 惰性幂等建表兜底。
- 数据迁移：`bot_commands` 内置指令种子补缺 23 → 33 条（checkin/points/rank/addpoints/addkw/delkw/listkw/addbad/delbad/listbad），幂等 upsert（`ON CONFLICT(type,name) DO UPDATE`，仅新指令写入，已有 23 条零触碰）。
- 缺口修复（2026-12-05）：种子原本只在 `scripts/db-init.ts`（本地 `npm run db:init` 手动执行），而部署链路对已有数据的表永不触碰、仓库不携带 db 文件 → 线上 `bot_commands` 停在 23 条，群管家指令从未上线。种子补进 `sql-upgrade-v3.0.6.sql` 后由工作流「Apply versioned SQL upgrade」步骤在下次部署幂等应用到线上 D1；本地 `prisma/bot-groups.db` 同步补种（33 条，重复执行验证不变）。
- 配套修复：`ensureApiLogsTable` 跨请求 Promise 缓存改为完成标记 boolean（Cloudflare workerd 禁止 settle 上一请求创建的 Promise，线上 API 日志页报 "This promise was created by a request that has since ended"）；管理端「功能配置」弹窗新增群管家三面板开关与参数（签到积分/关键词自动回复/违规词防护，落 `bots.config.checkin/keywords/moderation`），此前 v3.0.6 运行时门禁无任何开启入口。
- 验证：迁移文件本地库应用 + 重复执行幂等（33 条不变）；`scripts/smoke-groupops.ts` 25 项断言 ALL PASSED；ESLint / `tsc --noEmit` 0 错误。

## v4.0.0

- Schema：新增广告机器人两表 `ad_campaigns`（投放配置：机器人、内容、内嵌按钮、目标会话、发布方式、调度计划）与 `ad_publish_logs`（每次发布按目标会话的发送/置顶结果流水），配套索引 `idx_ad_campaigns_due`、`idx_ad_publish_logs_campaign`；`schema.sql` 同步追加。
- 数据迁移：权限种子 `ads:view` / `ads:manage`（保留高位 ID 900000011/900000012），超级管理员授予两项、运营角色仅授予 `ads:view`；后台菜单在「机器人」分组下新增「广告机器人」(/admin/ads，id 900000010)。全部为守卫式 `INSERT OR IGNORE`，无既有数据改动。
- 迁移文件：`prisma/sql-upgrade-v4.0.0.sql`（SQLite 与 D1 共用；DDL 全部 `IF NOT EXISTS`，种子与菜单插入均幂等）。（**2026-12-15 已并入 `sql-upgrade-v4.0.4.sql` 并删除**，见 v4.0.4）
- 验证：在 v3.0.6 旧库快照副本上整文件连续执行两次，两表与索引均就位、权限 2 条、菜单 1 条、super_admin 授权 2 条、operator 授权 1 条保持不变，`PRAGMA integrity_check` = ok；`npm run db:init` 在现有库补齐表结构并补种权限/菜单；`npm run build` 通过。
- 说明：定时发布调度器仅运行在 Node 常驻进程（instrumentation 启动，每 30 秒扫描）；Cloudflare Workers 形态无常驻进程，仅支持管理端手动发布。

## v4.0.1

- Schema：无新增/修改/删除表、列、索引（v4.0.0 的 `ad_campaigns` / `ad_publish_logs` 保持不变）；本版仅调整广告机器人接入方式与菜单/权限命名。
- 数据迁移：广告机器人不再单独新增创建入口，改为复用通用「新增机器人」流程，并在「机器人管理 → 功能配置 → 广告机器人」面板写入 `bots.config.adBot.enabled`；菜单 `/admin/ads` 更名为「广告配置」，权限名称同步为「查看广告配置 / 管理广告配置」。
- 迁移文件：`prisma/sql-upgrade-v4.0.1.sql`。自包含：从 <=v3.0.6 或 v4.0.0 均可一步升到 v4.0.1（DDL 全部 `IF NOT EXISTS`，权限/菜单守卫式插入，旧「广告机器人」菜单幂等更名），可重复执行。（**2026-12-15 已并入 `sql-upgrade-v4.0.4.sql` 并删除**，见 v4.0.4）
- 验证：导入的 v3.0.6 业务库 `prisma/tgbots-creator.db` 上执行迁移一次，`PRAGMA integrity_check` = ok；3 个机器人、2 个管理员、4 个群组、24 项系统设置完整保留；权限 2 条、菜单 1 条、super_admin 授权 2 条就位。
- 打包：随包主库切换为 `prisma/tgbots-creator.db`（.env 的 DATABASE_URI 同步指向），旧 `prisma/bot-groups.db` 不再随包。

## v4.0.2

- Schema：`ad_campaigns` 表结构重做 —— 移除 `bot_id` / `content_text` / `media_url` / `buttons_json` / `targets_json` / `publish_mode` / `pin_silent` 列，新增 `content_html`（wangeditor 富文本）、`media_json`（≤9 件上传媒体件 [{type,key,name,size}]）、`pin`（置顶开关）；`ad_publish_logs` 结构不变；`schema.sql` 同步。
- 迁移文件：`prisma/sql-upgrade-v4.0.2.sql`。自包含：全新库（<=v3.0.6）按新结构直接建表 + 权限/菜单守卫式种子；**v4.0.0/v4.0.1 旧结构表的重建不由 SQL 承载**（纯 SQL 无法对两种结构同时幂等），由应用层 `ensureAdTables` 列探测执行数据保留重建（建影子表 → 旧列映射拷贝 → 换名；与 `ensureAppSchema` 列探测兜底同模式，node:sqlite 与 D1 双端生效）。（**2026-12-15 已并入 `sql-upgrade-v4.0.4.sql` 并删除**，见 v4.0.4）
- 数据迁移映射：`title` 保留；`content_text` → `content_html`；`publish_mode='pin'` → `pin=1`；`content_type` photo/video → `media`（旧 URL 媒体无法迁移为上传件，`media_json` 置空，正文保留为说明文案）；调度/状态/错误/时间字段原名平移。
- 行为变化：广告配置与机器人配置彻底分离 —— 广告配置页只含广告本身数据（名称/内容类型/富文本/媒体/置顶/调度）；机器人功能配置「广告配置」面板（`bots.config.adBot = {enabled, campaignId}`）选择广告，该机器人把所选广告发布到其登记（group_bot_admins active）的全部群组/频道；媒体发布时经 Bot API multipart（InputFile）直传 Telegram 服务器（1 件=单图文/单视频+说明，2-9 件=宫格相册）。
- 验证：v3.0.6 库副本应用 v4.0.2 SQL 两次（新表/索引/权限/菜单幂等不变，integrity ok）；当前库重复应用幂等；旧结构库经 `npm run db:init`（ensureAdTables）重建为新结构（列集合与 schema.sql 一致，integrity ok）；真实 Telegram E2E：图片 multipart 直传 + sendPhoto（HTML 说明文案）+ pinChatMessage 成功，置顶权限不足的群按目标会话落库精确错误（Bad Request: not enough rights…），测试消息已从线上群组清理。

## v4.0.3

- Schema：`ad_campaigns` 新增 `start_at` / `end_at`（发布时段窗口，任一可空 = 不限，定时与手动发布均只在窗口内执行）、`price`（发布价格，元，REAL）、`alliance_enabled` / `alliance_id`（佣金联盟开关与关联）；新增表 `ad_alliances`（联盟名称/图标键/介绍/佣金类型 rate|fixed/佣金值/结算说明）、`ad_click_logs`（广告点击统计：campaign_id + 目标 URL，不采集用户 PII）、`api_keys`（外部发布凭据：SHA-256 哈希唯一索引 + 展示用前后缀 + enabled/last_used_at）；`schema.sql` 同步。
- 迁移文件：`prisma/sql-upgrade-v4.0.3.sql`。自包含：裸 `ALTER TABLE ADD COLUMN`（SQLite 无 ADD COLUMN IF NOT EXISTS；D1 侧由部署工作流 d1-upgrade-filter.mjs 幂等过滤，本地由应用层 ensureAdTables 列探测幂等补齐）+ 三新表 `CREATE IF NOT EXISTS` + apikeys 权限守卫式种子（ID 900000013/14，super_admin 独享授权）+ 「API Key 管理」菜单（/admin/api-keys，sort 10，置于系统设置之后：sort_order>=10 的顶级菜单先 +1 腾位，位移与插入同以 path 不存在为守卫 → 重复执行零写入）。（**2026-12-15 已并入 `sql-upgrade-v4.0.4.sql` 并删除**，见 v4.0.4）
- 行为变化：机器人功能配置 `bots.config.adBot = {enabled, campaignIds}`（有序数组 = 发布顺序；兼容读取 v4.0.2 旧单值 campaignId）；每个广告机器人可关联多条广告、多个广告机器人可关联同一条广告、同时到期的定时广告按机器人配置顺序发布。发布管道新增联盟头拼接（buildAdTelegramHtml：🤝 联盟名称+介绍，计入消息长度预算）与点击追踪链接改写（正文/文案 http(s) 链接 → `api.base_url` 域名下 `/api/ads/click?t=HMAC 签名令牌`，点击落库后 302；基址未配置或为 localhost 时不改写）。外部接口 `POST /api/external/ads/publish`（Bearer apikey，body 传 campaignId）与管理后台「立即发布」同一管道（含时段窗口校验）。
- 验证：v4.0.2 结构库副本应用 v4.0.3 SQL 两次（幂等过滤后第二次零写入，列/表/权限/菜单不变，integrity ok）；v3.0.6 副本 + 全部版本 SQL 链式升级 ok；当前库迁移后 `ensureAdTables` 探测零补齐；真实 Telegram E2E 与 UI 全链路实测见 worklog。
- 追加（2026-12-14，v4.0.3 重新打包）：无 schema 变更。修复 `src/services/rich-html.ts` 转换管道三处根因缺陷：①代码块（`<pre><code>`）内文本原样保留换行/缩进（此前 `\s+` 折叠把多行代码压成一行，图2 样式置顶代码块消息受损）并把 wangeditor 源码回写产生的 `\r\n` 规范为 `\n`；②文本实体（`&lt;`/`&gt;`/`&nbsp;`/`&reg;` 及数字实体）先解码再按需转义，修复二次转义导致正文显示 `&amp;lt;` 乱码；③补齐文档声明的 h1-h5 → `<b>` 标题映射并保持标题独立成行；移除 `finish()` 中只会误伤代码块连续空行的 `\n{3,}` 压缩规约。回归脚本 `scripts/test-rich-html.ts` 26 项断言全过；真实 Telegram E2E：图1 公告式普通消息 2/2 群发送成功、图2 多行 JSON 代码块置顶消息发送+pinChatMessage 成功（置顶权限不足的群按目标会话落库精确错误），测试消息已全部 unpin+delete 清理。

## v4.0.4

- Schema：`ad_campaigns` 新增 `buttons_json`（v4.0.0/v4.0.1 曾有同名列承载机器人级内嵌按钮，v4.0.2 重构移除；本版按新需求回归 ad 级 —— 按钮属于广告消息本身，语义为 URL 型 InlineKeyboard 行列结构 `[[{text,url},…],…]]`）；`ad_publish_logs` 不变（`pinned`/`unpinned_at` 列自 v4.0.0 起已具备，本版单置顶规则直接复用）；`prisma/schema.sql` 同步。
- 迁移文件：`prisma/sql-upgrade-v4.0.4.sql`。**2026-12-15 合并（用户要求）**：将 `sql-upgrade-v4.0.0.sql` / `v4.0.1.sql` / `v4.0.2.sql` / `v4.0.3.sql` 的全部升级并入本文件并删除上述四个文件（沿用 v3.0.0 → v3.0.1 并入先例）。合并后自包含：任意 <=v3.0.6 旧库、或已应用 v4.0.0~v4.0.3 任一版本的库，均可只执行本文件一步无损升到 v4.0.4 目标结构。合并规则：① 建表基底取 v4.0.2 终态结构（v4.0.0/4.0.1 旧结构建表语句不并入——旧结构已被 v4.0.2 废弃，对已应用旧结构的库 CREATE IF NOT EXISTS 本就是 no-op，其结构收敛仍由应用层 ensureAdTables 数据保留重建承载；并入旧结构 CREATE 反而会使全新库先建出旧表、后续终态 CREATE 被 IF NOT EXISTS 跳过，违背自包含目标）；② v4.0.1 的权限/菜单更名 UPDATE 保留（收敛 v4.0.0 旧名「广告机器人」，守卫不覆盖用户自定义改名）；③ v4.0.3 的 5 列与 v4.0.4 的 buttons_json 照写裸 `ALTER TABLE ADD COLUMN`（D1 侧由部署工作流 d1-upgrade-filter.mjs 幂等过滤，本地由应用层 ensureAdTables 列探测幂等补齐；全新库顺序执行建表 → ALTER 即得全部 21 列）；④ ads/apikeys 权限、角色授权、/admin/ads 与 /admin/api-keys 菜单（含 sort>=10 顶级菜单腾位）种子全部守卫式幂等，重复执行零写入。
- 验证（合并后重跑 `scripts/test-migrate-v404.ts`，31 项断言全过）：A) v4.0.4 结构库幂等重放（filter 过滤后 6 条 ALTER 全剔除，结构/种子/菜单/业务数据零变化，integrity ok）；B) 模拟 <=v3.0.6 旧库（摘除广告域 5 表 + 4 权限 + 2 菜单 + 镜像还原腾位）经 d1-upgrade-filter 一步升级 → 5 表 4 索引就位、ad_campaigns 21 列与 schema.sql 一致、buttons_json 类型/默认值正确、权限 4 条命名统一、授权 super_admin 4 项 / operator 仅 ads:view、两菜单就位且腾位收敛回初始态、非广告域业务数据不变；C) 升级后二次 filter 执行零变化；D) 裸 ALTER 重复应用被 SQLite 拒绝（预期，幂等由 filter/ensureAdTables 承担）。`npx tsc --noEmit` / ESLint / `npm run build` 通过。
- 行为变化（本轮 5 项需求）：
  1. **Edge 定时器**：Cloudflare Pages/Workers 定时/重复发布不再只有 Node 手动 —— `pages-adapter/worker.ts` 请求伴跑（每请求 waitUntil 后台经 app_settings.ads.edge_tick_at 单条 upsert 原子认领 30s 窗口 → 自调用 `POST /api/cron/ads`，令牌 app_settings.ads_cron_token 首次调用自动生成）+ workers 部署类型 Cron Triggers（workflow 生成 wrangler.toml `[triggers] crons=["* * * * *"]`，scheduled 以 api.base_url 调同一回调）；外部定时器可用 Bearer API Key 调用；回调执行 runDueAdCampaigns 与 Node 调度器同一条到期扫描管道（PROXY_MODE 透传形态伴跑自动跳过，防双库双发）。
  2. **单置顶规则**：置顶广告重复发布时先查 `getActivePinnedAdLog(campaign_id, chat_id)`（pinned=1 且 unpinned_at IS NULL 的最新一条）→ unpin 旧消息并标记 unpinned_at → 再 pin 新消息；unpin 失败不阻断新消息置顶（旧行保留供「取消置顶」重试）。同一广告在同一会话始终只有一条置顶；不同广告互不影响。
  3. **内嵌按钮**：保存侧 `parseAdButtonsText` 语法解析（每行一个按钮行、行内 `;;` 分隔、「按钮文字 | 链接」，@username 自动归一 t.me；最多 8 行×4 个、文字 ≤64 字）；相册消息（≥2 件媒体）与按钮互斥（Bot API sendMediaGroup 无 reply_markup，保存时拒绝）；发布侧纯文字与单件媒体消息经 reply_markup 携带，按钮 URL 经 `trackAdButtonUrl` 点击追踪改写（与正文链接同令牌机制）；置顶消息首按钮显示在 Telegram 置顶栏（客户端原生行为）；仿真屏同步渲染按钮行。
  4. **插入链接卡片**：富文本编辑器「插入链接」弹窗改为 URL 链接/群组/频道/BOT 四 tab（参考 mfzl insertLinkPan，原生 insertLink toolbar 替换为 insertLinkPan）；资源 tab 支持 卡片样式/简单链接 —— 卡片为 link-card void 块级元素（renderElems/elemsToHtml/parseElemsHtml/editorPlugin isVoid 四件套，mfzl 同款），序列化为单行 `div[data-w-e-type=link-card]`（data-kind/title/url/meta/action），编辑器画布显示图标卡片；`rich-html.ts` TelegramHtmlBuilder 识别 link-card → 「类型 emoji + 加粗标题 / meta / action 蓝色链接」三行并跳过卡片内部标记（skipDivDepth 嵌套计数），发布与预览同管道。
  5. **Markdown 源码切换**：工具栏「Markdown 源码」按钮（viewMarkdownSource，位于 viewHtmlSource 之后）；HTML↔Markdown 双向转换（turndown + turndown-plugin-gfm / marked breaks:true），可视化/HTML 源码/Markdown 源码三态互斥切换、编辑内容切回可视化时写回编辑器；link-card 以单行 HTML 块在 markdown 中原样保留（round-trip 不丢失）。
- 验证：迁移（v4.0.3 结构副本应用 v4.0.4 SQL + d1-upgrade-filter 幂等过滤 + ensureAdTables 列探测）见 worklog；`npx tsc --noEmit` 与改动文件 ESLint 通过；rich-html link-card 转换单测（scripts/test-rich-html.ts 扩展）全过；UI 全链路与真实 Telegram E2E 见 worklog。

## v4.0.5

- Schema：`api_keys` 新增 `key_plain`（完整 API Key 随库存储，支持管理后台随时完整显示 + 复制；鉴权仍按 `key_hash` 比对不变；v4.0.3~4.0.4 旧 Key 该列为 NULL，管理页相应按钮禁用并提示）；新增表 `api_key_call_logs`（外部发布接口调用统计流水：key_id / success / status_code / latency_ms / ip / detail，配套索引 `idx_api_key_call_logs_key`）；`prisma/schema.sql` 同步。
- 迁移文件：`prisma/sql-upgrade-v4.0.5.sql`（裸 `ALTER TABLE ADD COLUMN` + 新表 `CREATE IF NOT EXISTS`；D1 侧由部署工作流 d1-upgrade-filter.mjs 幂等过滤，本地由应用层 ensureAdTables 列探测（AD_API_KEY_UPGRADE_COLUMNS）幂等补齐）。无权限/菜单/种子数据变更。
- 行为变化（本轮 2 项需求）：
  1. **API Key 完整显示 + 复制 + 调用统计**：列表默认脱敏（`tgak-前…后`），眼睛按钮切换完整显示、复制按钮复制完整 Key；外部接口每次调用（鉴权成功后无论成败）写入 `api_key_call_logs`（成功=发布全部成功，其余含 400/404/5xx/部分目标失败均记失败；记录 HTTP 状态码、响应时长、调用方 IP（x-forwarded-for 首段 / cf-connecting-ip / x-real-ip）、结果摘要）；管理页点击行展开统计卡（总调用/成功/失败次数、平均与最近响应时长、最近调用方 IP/时间）与最近 10 条调用明细，再次点击收起。鉴权失败（无有效 Key）不记录（无 key 归属）。
  2. **空库启动自愈（本地 dev 报错根因修复）**：`.gitignore` 排除 `prisma/*.db` → git clone / 新环境没有库文件时 `node:sqlite` 新建空库，此前启动任务直接查表报一片 `no such table`（bots / app_settings / verification_sessions…）。修复：`scripts/db-init.ts` 的建表 + 种子逻辑整体抽到 `src/database/bootstrap.ts`（fs/path 经 new Function 动态加载保证 Edge bundle 安全），`instrumentation.ts` Node 形态启动时先调 `ensureDatabaseBootstrap()` —— 检测 admin_users 表缺失（空库）即自动建表 + 种子（与 `npm run db:init` 同一管道），已初始化的库零开销直接通过；`scripts/db-init.ts` 变 CLI 薄壳（保留手动重建/修补用），`seed-builtin-commands.ts` 的 BUILTIN_COMMANDS 引用同步切换。
- 验证：`scripts/test-migrate-v405.ts` 11 项断言全过（已就位库过滤后零 ALTER 且重放零变化 / 模拟 v4.0.4 库一步升级 key_plain + call_logs 就位 / 裸 ALTER 重复应用被拒）；`test-migrate-v404.ts` 修复副本 WAL 缺失缺陷（复制前 checkpoint 源库，同 package.mjs）后 31 项全过；空库自愈 E2E：移除库文件 → dev 启动日志出现 bootstrap 自愈（44 表 / admin / 28 权限 / 20 菜单 / 36 指令 / api_keys 已含 key_plain 列），还原业务库后 integrity ok；`db:init` / `seed:commands` CLI 回归幂等；UI 全链路实测（新建 Key → 脱敏/完整显示切换/复制 → 外部调用 404/400 落统计 → 行展开统计卡与明细 → 再次点击收起）；`npx tsc --noEmit` / ESLint / `npm run build` 通过。

## v4.0.6

- Schema：新增表 `tgapi_gate_bans`（TGAPI 门禁风控台账：bot_id+user_id 唯一、fail_count 连续核验失败计数、banned_until UTC ISO 封禁到期时间、status active/expired/lifted）及唯一索引 `tgapi_gate_bans_bot_user_key`；`schema.sql` 同步；`bootstrap.ts` 同步 DDL（空库自愈）。
- 数据迁移：纯新建表，无存量数据搬迁。
- 行为变化：门禁验证码连续 3 次核验失败（网络错误不计）→ 封禁 30 分钟（用户侧中性文案）；无定时任务 —— 过期为懒判定，仅两处改写状态：用户再次验证时（checkTgApiGateBan）与管理后台打开解锁用户列表时（listTgApiGateBans 内先 expire-due）；管理后台解锁面板新增「风控用户」表（状态 风控30分钟/已过期/已解除 + 操作栏「解除风控」）；解锁台账状态文案「有效」更名「已解锁」；门禁外部核验失败的用户侧消息统一为「核验未通过：验证码无效」（上游原始原因仅进服务端日志）。
- 迁移文件：`prisma/sql-upgrade-v4.0.6.sql`（CREATE IF NOT EXISTS + IF NOT EXISTS 索引，SQLite 与 D1 共用，幂等可重跑）。
- 验证：本地 SQLite 副本应用迁移两次（第二次零变化）；`npx tsc --noEmit` / ESLint 通过；门禁 3 次失败封禁 → 到期懒判定 → 手动解除全链路实测见 worklog。

## v4.0.7

- Schema：无表/列/索引结构变更；`bot_commands` 内置指令字典新增 `/empty`（`empty` / 无指令菜单），`src/database/bootstrap.ts` 的 `BUILTIN_COMMANDS` 同步。
- 数据迁移：必须更新旧库字典以使其可选中，迁移文件 `prisma/sql-upgrade-v4.0.7.sql`（`INSERT OR IGNORE` 守卫式插入，SQLite 与 D1 共用，幂等可重跑）。（**2026-12-28 已并入 `sql-upgrade-v4.0.8.sql` 并删除**，见 v4.0.8）
- 行为变化：选中 `/empty` 后 Telegram 指令菜单同步一律 `setMyCommands([])`（含 `/start`）；自定义键盘与内嵌按钮的「设置平台」「语言」默认配置改为自定义子菜单；`/language` 按 `tgapi_value` 策略匹配 中文/Chinese、English/英文（不区分大小写）切换；门禁解锁两项对齐为通用能力覆盖消息内嵌按钮/自定义键盘/指令菜单；运行端用户提示文案中性化。
- 验证：`npx tsc --noEmit`、改动文件 ESLint、本地内存 SQLite 迁移幂等执行（重复两次仅 1 行 `empty`）、语言策略与默认子菜单解析断言全过；`npm run build` 因沙箱 safe-delete 批量删除阈值在 Next.js 清理 `.next` 阶段被拦截，非代码编译错误。

## v4.0.8

- Schema：新增用户反馈（客服支持工单）两表 —— `feedback_tickets`（工单：bot_id / user_id / chat_id / username / first_name / content_type / text / file_id / message_id / status `open|replied|closed` / created_time / updated_time）与 `feedback_replies`（工单往来：ticket_id / from_admin / admin_id / admin_username / content_type / text / file_id / message_id / delivery_error / created_time），配套索引 `idx_feedback_tickets_bot_status`、`idx_feedback_tickets_user`、`idx_feedback_replies_ticket`；`prisma/schema.sql` 与 `src/database/bootstrap.ts`（空库自愈 DDL）同步。
- 数据迁移：权限种子 `feedback:view`（id 900000041）/ `feedback:manage`（900000042），超级管理员授予两项、运营角色仅授予 `feedback:view`；「机器人」分组下新增二级菜单「用户反馈」(/admin/feedback，id 900000040)。纯新建表与种子，无存量数据搬迁。
- 迁移文件：`prisma/sql-upgrade-v4.0.8.sql`（**2026-12-29 已并入 `sql-upgrade-v4.0.9.sql` 并删除**，见 v4.0.9）（CREATE TABLE/INDEX IF NOT EXISTS + 权限/菜单守卫式插入 + 授权 INSERT OR IGNORE，SQLite 与 D1 共用，整文件幂等可重跑）。按规则 11/12 将未发布的 `sql-upgrade-v4.0.7.sql`（内置指令 `/empty` 字典插入）并入本文件并删除该中间文件 —— 自包含：v4.0.6 及更早的库只执行本文件即可一步升到 v4.0.8。
- 行为变化：
  1. **客服支持 / 用户反馈**：机器人「菜单和键盘」的内嵌按钮、自定义键盘按钮新增交互类型「客服支持 / 用户反馈」，指令库自定义指令 `/support` 同源入口。用户点击后机器人发送「客服支持」消息（附「➕ 提交工单」「🗂 我的工单」内嵌按钮）→ 提交工单（一条文字/图片/视频/文件/语音消息即提交，键盘只保留「❌ 取消」）→ 我的工单列表 → 工单详情（补充说明 / 关闭工单 / 返回）。客服在管理后台「机器人 → 用户反馈」按机器人/状态/关键字筛选并回复，回复经机器人送达用户私聊（附「查看工单」按钮，送达结果记录在工单往来）。全部 17 条文案可配置：普通机器人走「机器人默认文案」（`support_*` 键），TGAPI 申请机器人走「消息配置」中英文双语，默认值即产品默认文案。
  2. **「发送一条消息」附加内嵌按钮**：两个「菜单和键盘」弹窗（机器人管理 / TGAPI 申请）的「消息内嵌按钮」与「自定义键盘」中，交互为「发送一条消息(文本/图文/视频/相册)」时新增开关「添加消息内嵌按钮」，配置界面与「消息内嵌按钮」页签一致（多行多列、URL/点击交互、嵌套子菜单、数量与深度校验），按钮只附加在这一次发送的消息上（相册与内嵌按钮互斥，改为相册后另发一条按钮消息）。
  3. **文案调整**：机器人管理列表「功能配置」按钮改为「⚙️ 菜单和键盘」，弹窗标题同步。
- 验证：v4.0.7 业务库副本应用迁移两次（第二次零写入，`PRAGMA integrity_check` = ok，权限 2 条 / 菜单 1 条 / super_admin 授权 2 项 / operator 授权 1 项就位，`empty` 指令字典 1 行）；`npx tsc --noEmit`、全项目 ESLint、`npm run build` 通过；`scripts/test-support-flow.ts`（内存模拟 Telegram API 全链路：入口消息 → 提交/取消 → 列表/详情/补充/关闭 → 后台回复送达 → 附加内嵌按钮回调路由与子菜单导航）全过；管理后台「用户反馈」页经真实 HTTP 表单提交实测（详情与往来展示、回复、关闭、重新打开、删除四个 server action 全部生效；沙盒无 Telegram 网络，回复按「已记录、送达失败」如实落库并在页面展示原因；未登录调用被拒、媒体预览接口鉴权生效）；两个「菜单和键盘」弹窗经无头浏览器实测（机器人管理 / TGAPI 申请 × 消息内嵌按钮 / 自定义键盘四处的「添加消息内嵌按钮」开关与附加按钮编辑器均正常渲染，页面无运行时错误）。

## v4.0.9

- Schema：`feedback_tickets` 新增两列 —— `bot_name`（接收工单的机器人名称，提交时记录，机器人改名/删除后仍可追溯）、`phone`（用户手机号，能获取到时记录：TGAPI 申请机器人的申请记录，或用户在私聊中向机器人共享过的号码；否则为 NULL）。其余结构无变化；i18n 文案全部存放于 `bots.config` JSON（`textsI18n` / `tgapi.texts.<lang>`），不新增表/列，不产生额外 D1/KV 读写。
- 数据迁移：无需数据搬迁；既有工单两列为 NULL（管理端机器人名称回落机器人表当前名称，手机号显示「—」）。
- 迁移文件：`prisma/sql-upgrade-v4.0.9.sql`。按规则 11/12 将未发布的 `sql-upgrade-v4.0.8.sql`（/empty 指令字典、用户反馈两表、权限 / 角色授权 / 后台菜单）并入本文件并删除该中间文件 —— 自包含：v4.0.7 及更早的库只执行本文件即可一步升到 v4.0.9。文件内工单表按 v4.0.8 结构建表后以裸 `ALTER TABLE ... ADD COLUMN` 补两列（规则 3：新建库与既有库逐字执行均可通过；D1 侧由部署工作流 `scripts/d1-upgrade-filter.mjs` 剔除远端已存在的列，本地 SQLite 由应用启动时 `ensureAppSchema` / `ensureFeedbackTables` 的 `PRAGMA table_info` 列探测补齐）。
- 部署：`.github/workflows/pages-deploy.yml`（Cloudflare Pages / Workers 双部署类型，OpenNext）随仓库提供；工作流按 `package.json.version` 检测本迁移文件并幂等应用到 D1。
- 验证：
  - 迁移：v4.0.7 业务库副本逐字执行本文件（`feedback_tickets` / `feedback_replies` 两表 + 3 个索引新建，两列补齐，权限 2 条 / 菜单 1 条就位，`PRAGMA integrity_check` = ok）；全新库先执行 `prisma/schema.sql` 再执行经 `d1-upgrade-filter.mjs` 过滤后的本文件（两条 ALTER 因远端列已存在被剔除 → 仅守卫式插入生效，零冲突）；v4.0.8 结构库与无工单表库两种远端清单下过滤结果均保留两条 ALTER。
  - 代码：`npx tsc --noEmit`、全项目 ESLint、`npm run build` 通过；`scripts/smoke-i18n.ts`（注册表完整性、解析与空串语义、追加语言回退链、语言协商顺序、模板渲染、菜单/键盘按钮多语言、TGAPI 文案与平台按钮文案、客服支持文案，46 项）与 `scripts/test-support-flow.ts`（含群内仅引导私聊、工单记录接收机器人名称与共享手机号，43 项）全部通过。
