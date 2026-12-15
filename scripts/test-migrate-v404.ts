/**
 * v4.0.4 迁移验证（prisma/sql-upgrade-v4.0.4.sql，已合并 v4.0.0~v4.0.3 全部增量）：
 * A) 幂等重放（v4.0.4 结构库）：副本 + 自身 sqlite_master 清单 → d1-upgrade-filter
 *    过滤 → 6 条 ALTER 全部剔除 → 执行 → 表/列/种子/业务数据零变化、integrity ok；
 * B) 旧库一步升级（模拟 <=v3.0.6）：副本摘除广告域 5 表 + ads/apikeys 权限/菜单/
 *    角色授权，并镜像还原「API Key 管理」腾位 → 以该库清单 filter 执行合并文件 →
 *    5 表 4 索引就位、ad_campaigns 21 列、权限 4 条（「广告配置」命名）、授权 5 条、
 *    /admin/ads 与 /admin/api-keys（sort 10）菜单就位、腾位顶级菜单收敛回初始 sort、
 *    非广告域业务数据不变、integrity ok；
 * C) 升级后的库再次 filter 执行 → 结构/种子/数据零变化（整文件幂等）；
 * D) 裸 ALTER 重复应用预期 duplicate column（本地幂等由 ensureAdTables 列探测承担）。
 */
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(__dirname, "..");
const sourceDb = resolve(root, "prisma/tgbots-creator.db");
const sqlFile = resolve(root, "prisma/sql-upgrade-v4.0.4.sql");
const filterScript = resolve(root, "scripts/d1-upgrade-filter.mjs");
const workDir = resolve(root, "prisma/snapshots/.v404-migrate-test");

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const testDb = resolve(workDir, "copy.db");
// 源库为 WAL 模式：只复制主文件会丢失 -wal 中未 checkpoint 的页（含 schema 变更），
// 导致副本 schema 陈旧、幂等重放断言假失败 —— 复制前先 checkpoint（同 package.mjs）
for (let attempt = 1; attempt <= 5; attempt += 1) {
  try {
    const checkpoint = new DatabaseSync(sourceDb);
    checkpoint.exec("PRAGMA busy_timeout=3000;");
    checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    checkpoint.close();
    break;
  } catch (error) {
    if (attempt === 5) throw error;
  }
}
copyFileSync(sourceDb, testDb);

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} · ${name}`);
  if (!ok && detail !== undefined) console.log("  detail:", JSON.stringify(detail));
}

// d1-upgrade-filter 清单兼容格式（wrangler {result:{results}} 形态）
function runFilter(db: DatabaseSync, tag: string): string {
  const rows = db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != '_sync_meta'",
    )
    .all();
  const invPath = resolve(workDir, `inv-${tag}.json`);
  const outPath = resolve(workDir, `filtered-${tag}.sql`);
  writeFileSync(invPath, JSON.stringify({ result: [{ results: rows }] }));
  execFileSync("node", [filterScript, sqlFile, invPath, outPath]);
  return readFileSync(outPath, "utf8");
}

const INVENTORY_SQL =
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != '_sync_meta'";

function tableSet(db: DatabaseSync): string[] {
  const rows = db.prepare(`${INVENTORY_SQL} AND type='table'`).all() as { name: string }[];
  return rows.map((r) => r.name).sort();
}

function indexSet(db: DatabaseSync): string[] {
  const rows = db.prepare(`${INVENTORY_SQL} AND type='index' AND sql IS NOT NULL`).all() as { name: string }[];
  return rows.map((r) => r.name).sort();
}

function columnList(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function countRows(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function topMenus(db: DatabaseSync): { path: string; sort: number }[] {
  // 分组菜单 path 为空串不唯一 → path+sort 双键稳定排序，保证序列化对比确定性
  return (
    db
      .prepare("SELECT path, sort_order FROM menus WHERE parent_id = 0")
      .all() as { path: string; sort_order: number }[]
  )
    .map((r) => ({ path: r.path, sort: r.sort_order }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.sort - b.sort));
}

/** 全库幂等重放对比快照：表/索引/列/种子行数/顶级菜单/业务行数 */
function snapshot(db: DatabaseSync) {
  return {
    tables: tableSet(db),
    indexes: indexSet(db),
    adColumns: columnList(db, "ad_campaigns"),
    permissions: countRows(db, "permissions"),
    menus: countRows(db, "menus"),
    rolePermissions: countRows(db, "role_permissions"),
    topMenus: topMenus(db),
    bots: countRows(db, "bots"),
    groups: countRows(db, "group_bot_admins"),
  };
}

const TARGET_AD_COLUMNS = [
  "id", "title", "content_type", "content_html", "media_json", "pin",
  "schedule_mode", "scheduled_at", "interval_minutes", "next_run_at",
  "enabled", "last_run_at", "last_error", "created_time", "updated_time",
  "start_at", "end_at", "price", "alliance_enabled", "alliance_id",
  "buttons_json",
];

// ============ A) v4.0.4 结构库幂等重放 ============
{
  const db = new DatabaseSync(testDb);
  const before = snapshot(db);
  check("A-0 前置: 副本为 v4.0.4 结构（含 buttons_json）", columnList(db, "ad_campaigns").includes("buttons_json"));
  const filtered = runFilter(db, "A");
  check("A-1 过滤后不含任何 ALTER（6 列已在，全部剔除）", !/ALTER\s+TABLE/i.test(filtered), filtered);
  db.exec("BEGIN IMMEDIATE;");
  db.exec(filtered);
  db.exec("COMMIT;");
  const after = snapshot(db);
  check("A-2 重放后表/索引/列结构零变化", JSON.stringify([before.tables, before.indexes, before.adColumns]) === JSON.stringify([after.tables, after.indexes, after.adColumns]), { before: before.adColumns, after: after.adColumns });
  check("A-3 重放后种子零写入（permissions/menus/role_permissions 行数不变）", JSON.stringify([before.permissions, before.menus, before.rolePermissions]) === JSON.stringify([after.permissions, after.menus, after.rolePermissions]));
  check("A-4 重放后顶级菜单 sort 零变化", JSON.stringify(before.topMenus) === JSON.stringify(after.topMenus), { before: before.topMenus, after: after.topMenus });
  check("A-5 重放后业务数据行数不变", JSON.stringify([before.bots, before.groups]) === JSON.stringify([after.bots, after.groups]));
  check("A-6 integrity ok", (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok");
  db.close();
}

// ============ B) 模拟 <=v3.0.6 旧库 → 合并文件一步升级 ============
{
  const db = new DatabaseSync(testDb);
  const baseline = snapshot(db);
  // 摘除广告域 5 表 + 权限/菜单/授权，并镜像还原 v4.0.3 的腾位（sort>=10 顶级菜单 -1）
  db.exec(`
    DROP TABLE ad_campaigns;
    DROP TABLE ad_publish_logs;
    DROP TABLE ad_alliances;
    DROP TABLE ad_click_logs;
    DROP TABLE api_keys;
    DELETE FROM role_permissions WHERE permission_id IN (900000011, 900000012, 900000013, 900000014);
    DELETE FROM permissions WHERE id IN (900000011, 900000012, 900000013, 900000014);
    DELETE FROM menus WHERE path IN ('/admin/ads', '/admin/api-keys');
    UPDATE menus SET sort_order = sort_order - 1
      WHERE parent_id = 0 AND sort_order >= 10
        AND NOT EXISTS (SELECT 1 FROM menus WHERE path = '/admin/api-keys');
  `);
  const stripped = tableSet(db);
  check("B-1 前置: 广告域 5 表已摘除", ["ad_alliances", "ad_campaigns", "ad_click_logs", "ad_publish_logs", "api_keys"].every((t) => !stripped.includes(t)), stripped);
  check(
    "B-2 前置: ads/apikeys 权限与两菜单已摘除",
    countRows(db, "permissions") === baseline.permissions - 4 &&
      countRows(db, "menus") === baseline.menus - 2,
    { permissions: countRows(db, "permissions"), menus: countRows(db, "menus") },
  );
  const restoredTopMenus = topMenus(db);
  check(
    "B-3 前置: 腾位已镜像还原（sort>=10 顶级菜单 -1，无 /admin/api-keys）",
    !restoredTopMenus.some((m) => m.path === "/admin/api-keys") &&
      restoredTopMenus
        .filter((m) => m.sort >= 10 && m.path !== "/admin/api-keys")
        .every((m) => {
          const origin = baseline.topMenus.find((b) => b.path === m.path);
          return origin !== undefined && m.sort === origin.sort - 1;
        }),
    { restoredTopMenus, baseline: baseline.topMenus },
  );

  // 以摘除后库的清单过滤并执行合并文件（与部署工作流同一管道）
  const filtered = runFilter(db, "B");
  check("B-4 过滤后保留 6 条 ALTER（表缺失/列缺失 → 全部保留）", (filtered.match(/ALTER\s+TABLE/gi) ?? []).length === 6, filtered);
  db.exec("BEGIN IMMEDIATE;");
  db.exec(filtered);
  db.exec("COMMIT;");

  const tables = tableSet(db);
  check(
    "B-5 5 表就位",
    ["ad_alliances", "ad_campaigns", "ad_click_logs", "ad_publish_logs", "api_keys"].every((t) => tables.includes(t)),
    tables,
  );
  check(
    "B-6 4 索引就位",
    ["idx_ad_campaigns_due", "idx_ad_publish_logs_campaign", "idx_ad_click_logs_campaign", "idx_api_keys_hash"].every((i) => indexSet(db).includes(i)),
    indexSet(db),
  );
  const cols = columnList(db, "ad_campaigns");
  check(
    "B-7 ad_campaigns 21 列集合与 schema.sql 一致",
    JSON.stringify([...cols].sort()) === JSON.stringify([...TARGET_AD_COLUMNS].sort()),
    cols,
  );
  const buttonDef = (db.prepare("PRAGMA table_info(ad_campaigns)").all() as { name: string; type: string; dflt_value: string }[]).find((c) => c.name === "buttons_json");
  check("B-8 buttons_json 类型与默认值正确", buttonDef?.type === "TEXT" && buttonDef?.dflt_value === "'[]'", buttonDef);
  const permNames = db
    .prepare("SELECT id, code, name FROM permissions WHERE id BETWEEN 900000011 AND 900000014 ORDER BY id")
    .all() as { id: number; code: string; name: string }[];
  check(
    "B-9 权限 4 条且命名统一（广告配置 / API Key）",
    permNames.length === 4 &&
      permNames.some((p) => p.id === 900000011 && p.name === "查看广告配置") &&
      permNames.some((p) => p.id === 900000012 && p.name === "管理广告配置") &&
      permNames.some((p) => p.id === 900000013 && p.name === "查看API Key") &&
      permNames.some((p) => p.id === 900000014 && p.name === "管理API Key"),
    permNames,
  );
  const grants = db
    .prepare(
      "SELECT r.code, rp.permission_id FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE rp.permission_id BETWEEN 900000011 AND 900000014 ORDER BY r.code, rp.permission_id",
    )
    .all() as { code: string; permission_id: number }[];
  check(
    "B-10 授权就位：super_admin 4 项 / operator 仅 ads:view",
    grants.filter((g) => g.code === "super_admin").length === 4 &&
      grants.filter((g) => g.code === "operator").length === 1 &&
      grants.find((g) => g.code === "operator")?.permission_id === 900000011,
    grants,
  );
  const adMenu = db.prepare("SELECT title, icon, permission_code FROM menus WHERE path = '/admin/ads'").get() as { title: string; icon: string; permission_code: string } | undefined;
  check("B-11 菜单 /admin/ads 标题「广告配置」", adMenu?.title === "广告配置" && adMenu?.icon === "📣" && adMenu?.permission_code === "ads:view", adMenu);
  const apiKeyMenu = db.prepare("SELECT sort_order FROM menus WHERE path = '/admin/api-keys'").get() as { sort_order: number } | undefined;
  check("B-12 菜单 /admin/api-keys 以 sort 10 插入（系统设置之后）", apiKeyMenu?.sort_order === 10, apiKeyMenu);
  const upgradedTopMenus = topMenus(db);
  check(
    "B-13 腾位收敛：升级后顶级菜单状态与初始 v4.0.4 态完全一致（api-keys 回 sort 10，其余菜单回原值）",
    JSON.stringify(upgradedTopMenus) === JSON.stringify(baseline.topMenus) &&
      !upgradedTopMenus.some((m) => m.path === "/admin/settings" && m.sort !== 9) &&
      !upgradedTopMenus.some((m) => m.path === "/admin/api-keys" && m.sort !== 10),
    { upgradedTopMenus, baseline: baseline.topMenus },
  );
  check(
    "B-14 非广告域业务数据不变（bots/groups/permissions 基线）",
    countRows(db, "bots") === baseline.bots &&
      countRows(db, "group_bot_admins") === baseline.groups &&
      countRows(db, "permissions") === baseline.permissions,
  );
  check("B-15 integrity ok", (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok");
  db.close();
}

// ============ C) 升级后的库再次 filter 执行 → 整文件幂等 ============
{
  const db = new DatabaseSync(testDb);
  const before = snapshot(db);
  const filtered = runFilter(db, "C");
  check("C-1 过滤后不含任何 ALTER", !/ALTER\s+TABLE/i.test(filtered), filtered);
  db.exec("BEGIN IMMEDIATE;");
  db.exec(filtered);
  db.exec("COMMIT;");
  const after = snapshot(db);
  check("C-2 二次执行结构/列零变化", JSON.stringify([before.tables, before.indexes, before.adColumns]) === JSON.stringify([after.tables, after.indexes, after.adColumns]));
  check("C-3 二次执行种子零写入", JSON.stringify([before.permissions, before.menus, before.rolePermissions]) === JSON.stringify([after.permissions, after.menus, after.rolePermissions]));
  check("C-4 二次执行顶级菜单 sort 零变化", JSON.stringify(before.topMenus) === JSON.stringify(after.topMenus), { before: before.topMenus, after: after.topMenus });
  check("C-5 integrity ok", (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok");
  db.close();
}

// ============ D) 裸 ALTER 重复应用预期被 SQLite 拒绝 ============
{
  const db = new DatabaseSync(testDb);
  let duplicateRejected = false;
  try {
    db.exec('ALTER TABLE "ad_campaigns" ADD COLUMN "buttons_json" TEXT NOT NULL DEFAULT \'[]\';');
  } catch (error) {
    duplicateRejected = /duplicate column/i.test(String(error));
  }
  check("D-1 裸 ALTER 重复应用被 SQLite 拒绝（预期，幂等由 filter/ensureAdTables 承担）", duplicateRejected);
  db.close();
}

console.log(failures === 0 ? "\n迁移验证全部通过" : `\n${failures} 项失败`);
rmSync(workDir, { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);
