import type { Bot } from "grammy";
import type { BotContext } from "../context";
import { isAdmin } from "../filters";
import {
  adjustPoints,
  getCheckinPointsRow,
  listTopPoints,
  recordCheckin,
  type CheckinPointsRow,
} from "@/database/operations";
import type { CheckinFeatureConfig, BotFeatureConfig } from "@/services/bot-feature-config";

/**
 * 群管家套件 · 签到积分（v3.0.6）
 *
 * - /checkin（签到）：每日签到，连续签到叠加奖励分（Asia/Shanghai 日界）
 * - /points（积分）：查询个人积分 / 连续签到天数
 * - /rank（排行）：本群积分 Top 10
 * - /addpoints（调整积分）：管理员回复目标消息增减积分（支持负数）
 *
 * 指令本体注册在「内置指令库 + 指令菜单勾选」（builtin-commands.ts），按
 * ctx.botFeature.checkin.enabled 运行时门禁；本文件额外注册裸词匹配
 * （"签到" / "积分" / "排行"），仅在功能面板开启的机器人实例上装配。
 * 主 bot（index.ts）无 bots 行 id，ctx.botId 未注入 → 一律优雅提示未启用。
 */

export const CHECKIN_BARE_TOKENS = ["签到", "打卡", "积分", "我的积分", "排行", "排行榜"];

function shanghaiDay(date: Date = new Date()): string {
  // en-CA locale 输出 YYYY-MM-DD；时区固定北京时间为签到日界
  return date.toLocaleString("en-CA", { timeZone: "Asia/Shanghai" });
}

function resolveCheckinConfig(feature: BotFeatureConfig | undefined): CheckinFeatureConfig | null {
  if (!feature?.checkin?.enabled) return null;
  return feature.checkin;
}

/** 群管家功能的通用门禁：botId 未注入（主 bot）或面板未开启 → 返回提示文本（null = 通过） */
export function resolveGroupOpsGate(
  ctx: BotContext,
  panel: "checkin" | "keywords" | "moderation",
): string | null {
  if (ctx.botId === undefined || !ctx.botFeature) {
    return "⚠️ 本机器人未启用群管家套件：请在 TGuard 管理后台「机器人 → 功能配置」开启对应面板。";
  }
  if (!ctx.botFeature[panel]?.enabled) {
    return "⚠️ 本机器人未开启该功能面板：请联系管理员在后台「功能配置」中开启。";
  }
  return null;
}

function displayName(ctx: BotContext): string {
  const from = ctx.from;
  if (!from) return "用户";
  return [from.first_name, from.last_name].filter(Boolean).join(" ") || String(from.id);
}

function pointsRowText(row: CheckinPointsRow, medal?: string): string {
  const streakPart = row.streak > 1 ? `（连续 ${row.streak} 天，最佳 ${row.bestStreak} 天）` : "";
  return `${medal ? `${medal} ` : ""}${row.firstName || row.username || `用户 ${row.userId}`}：${row.points} 分${streakPart}`;
}

/** /checkin — 每日签到 */
export async function cmdCheckin(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 签到仅在群组中可用。");
    return;
  }
  if (!ctx.from) return;
  const config = resolveCheckinConfig(ctx.botFeature)!;
  const day = shanghaiDay();
  const yesterday = shanghaiDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const result = await recordCheckin({
    botId: ctx.botId!,
    chatId: BigInt(chat.id),
    userId: BigInt(ctx.from.id),
    username: ctx.from.username ?? null,
    firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null,
    day,
    yesterday,
    basePoints: Math.max(1, config.basePoints),
    streakBonus: Math.max(0, config.streakBonus),
    maxStreakBonus: Math.max(0, config.maxStreakBonus),
  });
  if (result.already) {
    await ctx.reply(
      `📅 你今天已经签到过啦（${day}）。\n\n• 当前积分：${result.points}\n• 连续签到：${result.streak} 天`,
    );
    return;
  }
  await ctx.reply(
    `✅ 签到成功（${day}）！\n\n` +
      `• 今日获得：+${result.awarded} 分${result.awarded > config.basePoints ? `（含连续奖励 +${result.awarded - config.basePoints}）` : ""}\n` +
      `• 当前积分：${result.points}\n` +
      `• 连续签到：${result.streak} 天${result.streak >= 3 ? " 🔥" : ""}`,
  );
}

/** /points — 查询个人积分 */
export async function cmdPoints(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 积分查询仅在群组中可用。");
    return;
  }
  if (!ctx.from) return;
  const row = await getCheckinPointsRow(ctx.botId!, BigInt(chat.id), BigInt(ctx.from.id));
  if (!row) {
    await ctx.reply("📊 你还没有积分记录，发送「签到」或 /checkin 开始积累积分。");
    return;
  }
  await ctx.reply(
    `📊 ${displayName(ctx)} 的积分\n\n` +
      `• 积分：${row.points}\n` +
      `• 连续签到：${row.streak} 天\n` +
      `• 最佳连续：${row.bestStreak} 天\n` +
      `• 最近签到：${row.lastDay ?? "—"}`,
  );
}

/** /rank — 本群积分排行 */
export async function cmdRank(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 排行榜仅在群组中可用。");
    return;
  }
  const rows = await listTopPoints(ctx.botId!, BigInt(chat.id), 10);
  if (rows.length === 0) {
    await ctx.reply("🏆 暂无积分数据，发送「签到」抢沙发。");
    return;
  }
  const medals = ["🥇", "🥈", "🥉"];
  const lines = rows.map((row, index) => pointsRowText(row, medals[index]));
  await ctx.reply(`🏆 积分排行榜\n\n${lines.join("\n")}`);
}

/** /addpoints — 管理员调整积分（回复目标消息，支持负数扣减） */
export async function cmdAddPoints(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 该指令仅在群组中可用，且需要对目标用户的消息回复使用。");
    return;
  }
  const target = ctx.message?.reply_to_message?.from;
  if (!target || target.is_bot) {
    await ctx.reply("⚠️ 请先回复目标用户的消息，再使用：/addpoints [±积分]（如 /addpoints 50 或 /addpoints -10）");
    return;
  }
  const argText = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const delta = Number(argText);
  if (!Number.isFinite(delta) || delta === 0) {
    await ctx.reply("⚠️ 积分增量无效：/addpoints [±积分]（如 /addpoints 50 或 /addpoints -10）");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await ctx.reply("⚠️ 该指令仅群管理员可用。");
    return;
  }
  const row = await adjustPoints({
    botId: ctx.botId!,
    chatId: BigInt(chat.id),
    userId: BigInt(target.id),
    username: target.username ?? null,
    firstName: [target.first_name, target.last_name].filter(Boolean).join(" ") || null,
    delta: Math.trunc(delta),
  });
  await ctx.reply(
    `✅ 已调整 ${[target.first_name, target.last_name].filter(Boolean).join(" ") || target.id} 的积分 ${delta > 0 ? "+" : ""}${Math.trunc(delta)}，当前 ${row?.points ?? 0} 分。`,
  );
}

/**
 * 裸词匹配（"签到"/"积分"/"排行"…）：仅在功能面板开启的实例上装配。
 * 命中即消费（不再放行后续中间件），未命中放行 next()。
 */
export function registerCheckinBareText(bot: Bot<BotContext>, feature?: BotFeatureConfig): void {
  if (!feature?.checkin?.enabled) return;
  bot.on("message:text", async (ctx, next) => {
    const text = (ctx.msg?.text ?? "").trim();
    if (!text || text.startsWith("/") || ctx.from?.is_bot) {
      await next();
      return;
    }
    if (ctx.chat?.type !== "group" && ctx.chat?.type !== "supergroup") {
      await next();
      return;
    }
    if (!CHECKIN_BARE_TOKENS.includes(text)) {
      await next();
      return;
    }
    if (text === "签到" || text === "打卡") {
      await cmdCheckin(ctx);
      return;
    }
    if (text === "排行" || text === "排行榜") {
      await cmdRank(ctx);
      return;
    }
    await cmdPoints(ctx);
  });
}

/** 管理员判定（群管家套件）：平台管理员或 Telegram 群管理员 */
export async function isGroupOpsAdmin(ctx: BotContext): Promise<boolean> {
  if (isAdmin(ctx.from?.id)) return true;
  if (!ctx.chat || !ctx.from) return false;
  try {
    const member = await ctx.api.getChatMember(ctx.chat.id, ctx.from.id);
    return member.status === "creator" || member.status === "administrator";
  } catch {
    return false;
  }
}
