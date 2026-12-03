/**
 * GET /api/admin/backup/tables — 可备份表清单（运行时枚举数据库全部业务表 + 行数），
 * 备份页多选导出消费。新增表零维护自动出现在清单中。
 *
 * D1 限额精简（v3.0.6）：旧实现 = loadTableCatalog(1 + N×PRAGMA) + 逐表 COUNT(*) ≈ 50+ 条
 * 查询/次刷新，在 Cloudflare D1 上既吃每日行读取配额又易超时（超时返回 HTML 错误页，
 * 前端表现为 "Unexpected token '<' ... is not valid JSON"）。现实现 = 2 条查询：
 * sqlite_master 枚举表 + 全表 UNION ALL 一次性行数统计；并附 60s 进程内缓存
 * （刷新/多开页面不重复扫描）。表清单无需主键信息（主键仅在导出/回灌时由
 * loadTableCatalog 现场解析），不再逐表 PRAGMA。
 */
import { NextResponse } from "next/server";
import { getCurrentAdmin, hasPermission } from "@/lib/auth";
import { getDatabase } from "@/database/client";
import { driverOf } from "@/lib/backup/backup-runner";

/** 备份排除的运行时态表（与 whitelist.ts 同款） */
const EXCLUDED_TABLES = new Set(["admin_sessions"]);
/** 系统内部表前缀（sqlite_ 为 SQLite 系统表, _cf_ 为 D1 内部表） */
const INTERNAL_TABLE_PREFIXES = ["sqlite_", "_cf_"];

/** 行数统计缓存：60s 内重复打开/刷新备份页不重复全表扫描（D1 行读取配额保护） */
const globalForTables = globalThis as unknown as {
  __tgBakTablesCache?: { at: number; driver: string; tables: { name: string; rows: number }[] };
};
const TABLES_CACHE_TTL_MS = 60_000;

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export async function GET(): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  if (!hasPermission(admin, "settings:view")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }
  const cached = globalForTables.__tgBakTablesCache;
  if (cached && Date.now() - cached.at < TABLES_CACHE_TTL_MS) {
    return NextResponse.json({ ok: true, data: { tables: cached.tables, driver: cached.driver } });
  }

  const db = await getDatabase();
  const rows = await db.all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
  );
  const tables = rows
    .map((row) => row.name)
    .filter(
      (name) =>
        typeof name === "string" &&
        !EXCLUDED_TABLES.has(name) &&
        !INTERNAL_TABLE_PREFIXES.some((prefix) => name.startsWith(prefix)),
    );
  // 全表行数合并为单条 UNION ALL 查询（一次往返拿齐全部行数）。
  // 注意：表名标签必须用单引号字符串字面量 —— 双引号在 SQLite 中是标识符引用，
  // `SELECT "表名" AS tbl` 会被当作未知列报 "no such column"。
  const counts: { name: string; rows: number }[] = [];
  if (tables.length) {
    const unionSql = tables
      .map(
        (name) =>
          `SELECT '${name.replaceAll("'", "''")}' AS tbl, COUNT(*) AS c FROM ${quoteIdent(name)}`,
      )
      .join(" UNION ALL ");
    const countRows = await db.all<{ tbl: string; c: number }>(unionSql).catch((error: unknown) => {
      console.error("备份表清单行数统计失败:", error);
      return tables.map((name) => ({ tbl: name, c: Number.NaN }));
    });
    for (const name of tables) {
      const hit = countRows.find((r) => r.tbl === name);
      counts.push({ name, rows: Number.isFinite(Number(hit?.c)) ? Number(hit?.c) : 0 });
    }
  }
  const driver = driverOf(db);
  globalForTables.__tgBakTablesCache = { at: Date.now(), driver, tables: counts };
  return NextResponse.json({ ok: true, data: { tables: counts, driver } });
}
