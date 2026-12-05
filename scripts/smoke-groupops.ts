/**
 * v3.0.6 群管家套件冒烟测试：签到积分 / 关键词自动回复 / 违规词防护 数据层。
 * 独立临时数据库，不触碰真实库；断言失败非零退出。
 * 运行：npx tsx scripts/smoke-groupops.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getDatabase } from "@/database/client";
import {
  adjustPoints,
  createBadword,
  createKeyword,
  deleteBadword,
  deleteKeyword,
  ensureGroupOpsTables,
  getCheckinPointsRow,
  listEnabledBadwords,
  listEnabledKeywords,
  listTopPoints,
  recordCheckin,
} from "@/database/operations";
import { parseBotFeatureConfig } from "@/services/bot-feature-config";

// 独立临时库：先于首次 DB 调用设置（resolveDatabaseUri 在 getDatabase() 时才读取）
const tempDir = mkdtempSync(path.join(tmpdir(), "tguard-groupops-"));
process.env.DATABASE_URI = `file:${path.join(tempDir, "smoke.db")}`;

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${label}${detail !== undefined ? ` :: ${JSON.stringify(detail)}` : ""}`);
  }
}

const BOT = 9101n;
const CHAT = -409911001n;
const ALICE = 100001n;
const BOB = 100002n;

async function main(): Promise<void> {
  console.log("== ensureGroupOpsTables ==");
  await ensureGroupOpsTables();
  const info = await getDatabase();
  console.log(`  database: ${info.kind} ${info.displayPath}`);

  console.log("== 签到积分 ==");
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Shanghai" });
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toLocaleString("en-CA", {
    timeZone: "Asia/Shanghai",
  });
  const dayBefore = new Date(Date.now() - 48 * 60 * 60 * 1000).toLocaleString("en-CA", {
    timeZone: "Asia/Shanghai",
  });

  const first = await recordCheckin({
    botId: BOT, chatId: CHAT, userId: ALICE, username: "alice", firstName: "Alice",
    day: yesterday, yesterday: dayBefore, basePoints: 5, streakBonus: 2, maxStreakBonus: 10,
  });
  check("首次签到 awarded=基础分", !first.already && first.awarded === 5 && first.streak === 1, first);

  const second = await recordCheckin({
    botId: BOT, chatId: CHAT, userId: ALICE, username: "alice", firstName: "Alice",
    day: today, yesterday, basePoints: 5, streakBonus: 2, maxStreakBonus: 10,
  });
  check("连续第 2 天签到 awarded=7（5+2）", !second.already && second.awarded === 7 && second.streak === 2, second);
  check("累计积分 12", second.points === 12, second);

  const duplicate = await recordCheckin({
    botId: BOT, chatId: CHAT, userId: ALICE, username: "alice", firstName: "Alice",
    day: today, yesterday, basePoints: 5, streakBonus: 2, maxStreakBonus: 10,
  });
  check("同日重复签到幂等（already，不再加分）", duplicate.already && duplicate.points === 12, duplicate);

  await recordCheckin({
    botId: BOT, chatId: CHAT, userId: BOB, username: "bob", firstName: "Bob",
    day: today, yesterday, basePoints: 5, streakBonus: 2, maxStreakBonus: 10,
  });
  const capped = await recordCheckin({
    botId: BOT, chatId: CHAT, userId: 100003n, username: null, firstName: "Carol",
    day: today, yesterday, basePoints: 5, streakBonus: 2, maxStreakBonus: 0,
  });
  check("maxStreakBonus=0 时无连续奖励", !capped.already && capped.awarded === 5, capped);

  const rank = await listTopPoints(BOT, CHAT, 10);
  check("排行榜第一名是 Alice（12 分）", rank[0]?.userId === ALICE && rank[0]?.points === 12, rank);
  check("排行榜共 3 人", rank.length === 3, rank.length);

  const adjusted = await adjustPoints({
    botId: BOT, chatId: CHAT, userId: BOB, username: "bob", firstName: "Bob", delta: 50,
  });
  check("管理员加 50 分生效", adjusted?.points === 55, adjusted);
  const floored = await adjustPoints({
    botId: BOT, chatId: CHAT, userId: BOB, username: "bob", firstName: "Bob", delta: -1000,
  });
  check("大额扣分下限为 0", floored?.points === 0, floored);
  const aliceRow = await getCheckinPointsRow(BOT, CHAT, ALICE);
  check("getCheckinPointsRow 命中 Alice", aliceRow?.points === 12, aliceRow);

  console.log("== 关键词自动回复 ==");
  const kwLocal = await createKeyword({
    botId: BOT, chatId: CHAT, keyword: "购买", matchType: "contains",
    replyText: "请联系管理员 {{name}}",
  });
  const kwGlobal = await createKeyword({
    botId: BOT, chatId: null, keyword: "帮助", matchType: "exact", replyText: "查看 /help",
  });
  const kwDisabled = await createKeyword({
    botId: BOT, chatId: CHAT, keyword: "停用规则", matchType: "contains", replyText: "不应出现", enabled: false,
  });
  check("关键词创建返回行", kwLocal !== null && kwGlobal !== null && kwDisabled !== null);

  const localRows = await listEnabledKeywords(BOT, CHAT);
  check("生效列表不含停用规则", !localRows.some((row) => row.id === kwDisabled?.id), localRows);
  check("本群规则排序在全局规则之前", localRows[0]?.chatId === CHAT && localRows[localRows.length - 1]?.chatId === null, localRows);
  check("match_type 透传", localRows[0]?.matchType === "contains" && localRows[localRows.length - 1]?.matchType === "exact");

  if (kwLocal) {
    const removed = await deleteKeyword(BOT, kwLocal.id, CHAT);
    check("按 id 删除本群规则", removed);
  }
  check("删除后列表只剩全局规则", (await listEnabledKeywords(BOT, CHAT)).length === 1);

  console.log("== 违规词防护 ==");
  const badLocal = await createBadword({ botId: BOT, chatId: CHAT, pattern: "加微信", note: "引流广告" });
  const badRegex = await createBadword({ botId: BOT, chatId: CHAT, pattern: "re:(代|帮)刷", note: null });
  const badGlobal = await createBadword({ botId: BOT, chatId: null, pattern: "菠菜", note: null });
  check("违规词创建返回行", badLocal !== null && badRegex !== null && badGlobal !== null);
  const badRows = await listEnabledBadwords(BOT, CHAT);
  check("违规词列表含本群 2 条 + 全局 1 条", badRows.length === 3, badRows);
  if (badLocal) {
    const removed = await deleteBadword(BOT, badLocal.id, CHAT);
    check("按 id 删除违规词", removed);
  }

  console.log("== 功能配置解析 ==");
  const feature = parseBotFeatureConfig(
    JSON.stringify({
      checkin: { enabled: true, basePoints: 8, streakBonus: 3, maxStreakBonus: 20 },
      keywords: { enabled: true },
      moderation: { enabled: true, action: "warn", warnText: "注意群规" },
    }),
    false,
  );
  check("checkin 面板解析", feature.checkin.enabled && feature.checkin.basePoints === 8, feature.checkin);
  check("keywords 面板解析", feature.keywords.enabled === true);
  check("moderation 面板解析（warn + 自定义文案）", feature.moderation.enabled && feature.moderation.action === "warn" && feature.moderation.warnText === "注意群规", feature.moderation);

  const defaults = parseBotFeatureConfig("{}", false);
  check("缺省配置三大面板全关（升级零行为变化）", !defaults.checkin.enabled && !defaults.keywords.enabled && !defaults.moderation.enabled);
  check("缺省积分参数回退（5/2/10）", defaults.checkin.basePoints === 5 && defaults.checkin.streakBonus === 2 && defaults.checkin.maxStreakBonus === 10, defaults.checkin);

  console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILED`);
}

main()
  .catch((error) => {
    console.error("Smoke test crashed:", error);
    failures += 1;
  })
  .finally(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* Windows 文件占用时忽略清理 */
    }
    process.exitCode = failures === 0 ? 0 : 1;
  });
