/**
 * 数据库初始化 CLI（npm run db:init）：建表 + 种子的完整实现已抽到
 * src/database/bootstrap.ts（与 instrumentation 启动自愈共用同一管道）；
 * 本文件仅保留 CLI 壳 —— 加载 .env 后执行 runDatabaseInit。
 * Node 形态 dev/生产启动会自动检测空库并自愈（ensureDatabaseBootstrap），
 * 全新环境无需先手动执行本命令；本命令保留用于手动重建/修补种子。
 */
import { loadDotEnv } from "@/lib/dotenv";
import { runDatabaseInit } from "@/database/bootstrap";

loadDotEnv();

runDatabaseInit().catch((error) => {
  console.error("Database init failed:", error);
  process.exitCode = 1;
});
