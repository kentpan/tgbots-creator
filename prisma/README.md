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
