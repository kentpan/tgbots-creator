/**
 * v4.0.5 迁移验证（prisma/sql-upgrade-v4.0.5.sql）：
 * 1) 当前库副本（已应用）+ 自身 sqlite_master 清单 → d1-upgrade-filter 过滤
 *    → ALTER/CREATE 全部剔除 → 执行零变化、integrity ok；
 * 2) 模拟 v4.0.4 库（摘除 key_plain 列 + api_key_call_logs 表）→ 过滤执行
 *    → 列与表就位、api_keys 行数不变、integrity ok；
 * 3) 裸 ALTER 重复应用预期 duplicate column（本地幂等由 ensureAdTables 列探测承担）；
 * 4) ensureAdTables 列探测：对摘除列的副本重复 ensure 零报错、列就位（间接由
 *    dev server 启动路径承担，此处直接 SQL 校验列集合与目标一致）。
 */
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(__dirname, "..");
const sourceDb = resolve(root, "prisma/tgbots-creator.db");
const sqlFile = resolve(root, "prisma/sql-upgrade-v4.0.5.sql");
const filterScript = resolve(root, "scripts/d1-upgrade-filter.mjs");
const workDir = resolve(root, "prisma/snapshots/.v405-migrate-test");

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

function columnsOf(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

// ============ A) 已应用库幂等重放 ============
{
  const db = new DatabaseSync(testDb);
  const beforeKeys = (db.prepare("SELECT COUNT(*) AS n FROM api_keys").get() as { n: number }).n;
  const beforeCols = columnsOf(db, "api_keys");
  const filtered = runFilter(db, "A");
  // filter 既定行为：CREATE 归一 IF NOT EXISTS 后保留（对已存在表 no-op）,
  // 只有 ALTER 按远端列剔除 —— 幂等重放断言只针对 ALTER 与真实变化
  check("A-1 已就位库过滤后不含任何 ALTER", !/ALTER\s+TABLE/i.test(filtered), filtered);
  if (filtered.trim()) {
    db.exec("BEGIN IMMEDIATE;");
    db.exec(filtered);
    db.exec("COMMIT;");
  }
  check("A-2 重放后 api_keys 行数不变", (db.prepare("SELECT COUNT(*) AS n FROM api_keys").get() as { n: number }).n === beforeKeys);
  check("A-2b 重放后 api_keys 列集合不变", JSON.stringify(columnsOf(db, "api_keys")) === JSON.stringify(beforeCols));
  check("A-3 integrity ok", (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok");
  db.close();
}

// ============ B) 模拟 v4.0.4 库 → 应用 v4.0.5 ============
{
  const db = new DatabaseSync(testDb);
  // 模拟 v4.0.4：SQLite 无法 DROP COLUMN（老版本），用「建旧结构影子表 → 拷贝 → 换名」摘除 key_plain
  db.exec(`
    DROP TABLE IF EXISTS api_keys_v404;
    CREATE TABLE api_keys_v404 (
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
    INSERT INTO api_keys_v404 (id, name, key_hash, key_prefix, key_suffix, enabled, last_used_at, created_time, updated_time)
      SELECT id, name, key_hash, key_prefix, key_suffix, enabled, last_used_at, created_time, updated_time FROM api_keys;
    DROP TABLE api_keys;
    ALTER TABLE api_keys_v404 RENAME TO api_keys;
    DROP TABLE api_key_call_logs;
  `);
  check("B-1 前置: 副本为 v4.0.4 结构（无 key_plain、无 call_logs）", !columnsOf(db, "api_keys").includes("key_plain"));
  const filtered = runFilter(db, "B");
  check("B-2 过滤后保留 3 条增量（1 ALTER + 2 CREATE）", (filtered.match(/^(ALTER|CREATE)/gim) ?? []).length === 3, filtered);
  db.exec("BEGIN IMMEDIATE;");
  db.exec(filtered);
  db.exec("COMMIT;");
  const cols = columnsOf(db, "api_keys");
  check("B-3 key_plain 列就位", cols.includes("key_plain"), cols);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='api_key_call_logs'").all() as { name: string }[]);
  check("B-4 api_key_call_logs 表就位", tables.length === 1);
  const idx = (db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_api_key_call_logs_key'").all() as { name: string }[]);
  check("B-5 idx_api_key_call_logs_key 索引就位", idx.length === 1);
  check("B-6 integrity ok", (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok");
  db.close();
}

// ============ C) 裸 ALTER 重复应用预期被拒绝 ============
{
  const db = new DatabaseSync(testDb);
  let duplicateRejected = false;
  try {
    db.exec('ALTER TABLE "api_keys" ADD COLUMN "key_plain" TEXT;');
  } catch (error) {
    duplicateRejected = /duplicate column/i.test(String(error));
  }
  check("C-1 裸 ALTER 重复应用被 SQLite 拒绝（预期，幂等由 filter/ensureAdTables 承担）", duplicateRejected);
  db.close();
}

console.log(failures === 0 ? "\n迁移验证全部通过" : `\n${failures} 项失败`);
rmSync(workDir, { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);
