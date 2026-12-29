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
import type { BotTextResolver } from "@/services/bot-messages";
import { botText, replyText, requireBotText } from "./i18n";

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
    return botText(ctx, "go_gate_disabled");
  }
  if (!ctx.botFeature[panel]?.enabled) {
    return botText(ctx, "go_gate_panel_off");
  }
  return null;
}

function displayName(ctx: BotContext): string {
  const from = ctx.from;
  if (!from) return "";
  return [from.first_name, from.last_name].filter(Boolean).join(" ") || String(from.id);
}

function pointsRowText(row: CheckinPointsRow, medal: string | undefined, t: BotTextResolver): string {
  return t("go_rank_line", {
    medal: medal ?? "",
    name: row.firstName || row.username || t("go_rank_user_fallback", { id: String(row.userId) }),
    points: row.points,
    streak: row.streak > 1 ? row.streak : "",
    best: row.bestStreak,
  });
}

/** /checkin — 每日签到 */
export async function cmdCheckin(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyText(ctx, "go_checkin_group_only");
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
    await replyText(ctx, "go_checkin_already", { day, points: result.points, streak: result.streak });
    return;
  }
  await replyText(ctx, "go_checkin_done", {
    day,
    awarded: result.awarded,
    bonus: result.awarded > config.basePoints ? result.awarded - config.basePoints : "",
    points: result.points,
    streak: result.streak,
    fire: result.streak >= 3 ? "1" : "",
  });
}

/** /points — 查询个人积分 */
export async function cmdPoints(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyText(ctx, "go_points_group_only");
    return;
  }
  if (!ctx.from) return;
  const row = await getCheckinPointsRow(ctx.botId!, BigInt(chat.id), BigInt(ctx.from.id));
  if (!row) {
    await replyText(ctx, "go_points_empty");
    return;
  }
  await replyText(ctx, "go_points", {
    name: displayName(ctx),
    points: row.points,
    streak: row.streak,
    best: row.bestStreak,
    last: row.lastDay ?? "—",
  });
}

/** /rank — 本群积分排行 */
export async function cmdRank(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyText(ctx, "go_rank_group_only");
    return;
  }
  const rows = await listTopPoints(ctx.botId!, BigInt(chat.id), 10);
  if (rows.length === 0) {
    await replyText(ctx, "go_rank_empty");
    return;
  }
  const medals = ["🥇", "🥈", "🥉"];
  const t = requireBotText(ctx);
  const lines = rows.map((row, index) => pointsRowText(row, medals[index], t));
  await replyText(ctx, "go_rank", { lines: lines.join("\n") });
}

/** /addpoints — 管理员调整积分（回复目标消息，支持负数扣减） */
export async function cmdAddPoints(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "checkin");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyText(ctx, "cmd_mod_group_only");
    return;
  }
  const target = ctx.message?.reply_to_message?.from;
  if (!target || target.is_bot) {
    await replyText(ctx, "go_addpoints_need_reply");
    return;
  }
  const argText = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const delta = Number(argText);
  if (!Number.isFinite(delta) || delta === 0) {
    await replyText(ctx, "go_addpoints_invalid");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await replyText(ctx, "go_admin_only");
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
  await replyText(ctx, "go_addpoints_done", {
    name: [target.first_name, target.last_name].filter(Boolean).join(" ") || String(target.id),
    delta: `${delta > 0 ? "+" : ""}${Math.trunc(delta)}`,
    points: row?.points ?? 0,
  });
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
