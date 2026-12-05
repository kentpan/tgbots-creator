import type { Bot } from "grammy";
import type { BotContext } from "../context";
import {
  createKeyword,
  deleteKeyword,
  ensureGroupOpsTables,
  listEnabledKeywords,
  type KeywordRow,
} from "@/database/operations";
import type { BotFeatureConfig } from "@/services/bot-feature-config";
import { resolveGroupOpsGate, isGroupOpsAdmin } from "./checkin";

/**
 * 群管家套件 · 关键词自动回复（v3.0.6）
 *
 * 管理员在群内维护「关键词 → 回复」规则库（存 bot_keywords，chat 级 + 机器人级全局），
 * 成员发送命中关键词的消息时机器人自动回复。
 *
 * 管理指令（内置指令库 + 指令菜单勾选，adminOnly + groupOnly）：
 * - /addkw [exact|contains|regex] 关键词 | 回复文本
 * - /delkw 关键词 或 /delkw #id
 * - /listkw 查看本群规则
 *
 * 匹配优先级：本群规则在前（id 升序），机器人全局规则在后；同类内先配置先匹配。
 * 规则缓存 15 秒（进程内），增删后立即失效。
 */

interface KeywordCacheEntry {
  rows: KeywordRow[];
  loadedAt: number;
}

const KEYWORD_CACHE_TTL_MS = 15_000;

const globalForKeywords = globalThis as unknown as {
  tguardKeywordCache?: Map<string, KeywordCacheEntry>;
};

function keywordCache(): Map<string, KeywordCacheEntry> {
  if (!globalForKeywords.tguardKeywordCache) {
    globalForKeywords.tguardKeywordCache = new Map();
  }
  return globalForKeywords.tguardKeywordCache;
}

export function invalidateKeywordCache(botId?: bigint): void {
  const cache = keywordCache();
  if (botId === undefined) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(`${String(botId)}:`)) {
      cache.delete(key);
    }
  }
}

function matchKeyword(row: KeywordRow, text: string): boolean {
  const keyword = row.keyword;
  try {
    if (row.matchType === "exact") {
      return text.toLowerCase() === keyword.toLowerCase();
    }
    if (row.matchType === "regex") {
      return new RegExp(keyword, "i").test(text);
    }
    return text.toLowerCase().includes(keyword.toLowerCase());
  } catch {
    // 非法正则直接按字面包含处理，绝不让一条坏配置打断整个消息链
    return text.toLowerCase().includes(keyword.toLowerCase());
  }
}

function renderKeywordReply(reply: string, ctx: BotContext): string {
  const name = ctx.from ? [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") : "";
  return reply
    .replaceAll("{{name}}", name || "朋友")
    .replaceAll("{{id}}", ctx.from ? String(ctx.from.id) : "")
    .replaceAll("{{chat}}", ctx.chat?.title ?? "");
}

async function loadKeywords(botId: bigint, chatId: number): Promise<KeywordRow[]> {
  const key = `${String(botId)}:${String(chatId)}`;
  const cached = keywordCache().get(key);
  if (cached && Date.now() - cached.loadedAt < KEYWORD_CACHE_TTL_MS) {
    return cached.rows;
  }
  const rows = await listEnabledKeywords(botId, BigInt(chatId));
  keywordCache().set(key, { rows, loadedAt: Date.now() });
  return rows;
}

/** 关键词自动回复消息处理器：仅在功能面板开启的实例上装配 */
export function registerKeywordAutoReply(bot: Bot<BotContext>, feature?: BotFeatureConfig): void {
  if (!feature?.keywords?.enabled) return;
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
    if (ctx.botId === undefined) {
      await next();
      return;
    }
    let rows: KeywordRow[];
    try {
      rows = await loadKeywords(ctx.botId, ctx.chat.id);
    } catch (error) {
      console.warn("[keywords] 加载关键词规则失败:", error);
      await next();
      return;
    }
    const hit = rows.find((row) => matchKeyword(row, text));
    if (!hit) {
      await next();
      return;
    }
    await ctx.reply(renderKeywordReply(hit.replyText, ctx), {
      link_preview_options: { is_disabled: true },
    });
    // 命中即消费：不放行给 AI 客服等后续处理器
  });
}

const MATCH_TYPES = ["exact", "contains", "regex"] as const;

/** /addkw — 添加关键词规则（管理员） */
export async function cmdAddKeyword(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "keywords");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 关键词规则按群组维护，请在群组中使用 /addkw。");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await ctx.reply("⚠️ 该指令仅群管理员可用。");
    return;
  }
  const raw = typeof ctx.match === "string" ? ctx.match.trim() : "";
  if (!raw) {
    await ctx.reply(
      "⚠️ 用法：/addkw [exact|contains|regex] 关键词 | 回复文本\n\n" +
        "• 省略匹配方式默认 contains（包含匹配）\n" +
        "• exact = 完全一致；regex = 正则（忽略大小写）\n" +
        "• 回复文本支持变量：{{name}} 用户名、{{id}} 用户 ID、{{chat}} 群名\n" +
        "• 示例：/addkw contains 购买 | 请联系管理员 @admin",
    );
    return;
  }
  let matchType: (typeof MATCH_TYPES)[number] = "contains";
  let rest = raw;
  const firstToken = rest.split(/\s+/, 1)[0];
  if (MATCH_TYPES.includes(firstToken as (typeof MATCH_TYPES)[number])) {
    matchType = firstToken as (typeof MATCH_TYPES)[number];
    rest = rest.slice(firstToken.length).trim();
  }
  const separatorIndex = rest.indexOf("|");
  if (separatorIndex <= 0) {
    await ctx.reply("⚠️ 缺少「|」分隔的回复文本：/addkw [exact|contains|regex] 关键词 | 回复文本");
    return;
  }
  const keyword = rest.slice(0, separatorIndex).trim();
  const replyText = rest.slice(separatorIndex + 1).trim();
  if (!keyword || !replyText) {
    await ctx.reply("⚠️ 关键词与回复文本均不能为空：/addkw [exact|contains|regex] 关键词 | 回复文本");
    return;
  }
  if (matchType === "regex") {
    try {
      new RegExp(keyword, "i");
    } catch {
      await ctx.reply("⚠️ 正则表达式无效，请检查后重试。");
      return;
    }
  }
  await ensureGroupOpsTables();
  const row = await createKeyword({
    botId: ctx.botId!,
    chatId: BigInt(chat.id),
    keyword,
    matchType,
    replyText,
  });
  invalidateKeywordCache(ctx.botId);
  await ctx.reply(
    `✅ 关键词规则 #${row?.id ?? "?"} 已添加\n\n• 关键词：${keyword}\n• 匹配：${matchType}\n• 回复：${replyText.slice(0, 200)}`,
  );
}

/** /delkw — 删除关键词规则（管理员） */
export async function cmdDeleteKeyword(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "keywords");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 关键词规则按群组维护，请在群组中使用 /delkw。");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await ctx.reply("⚠️ 该指令仅群管理员可用。");
    return;
  }
  const arg = (typeof ctx.match === "string" ? ctx.match.trim() : "");
  if (!arg) {
    await ctx.reply("⚠️ 用法：/delkw 关键词 或 /delkw #规则ID（先用 /listkw 查看）");
    return;
  }
  await ensureGroupOpsTables();
  if (arg.startsWith("#") || /^\d+$/.test(arg)) {
    const id = BigInt(arg.replace("#", ""));
    const ok = await deleteKeyword(ctx.botId!, id);
    invalidateKeywordCache(ctx.botId);
    await ctx.reply(ok ? `✅ 已删除规则 #${String(id)}。` : `⚠️ 未找到规则 #${String(id)}（用 /listkw 查看）。`);
    return;
  }
  const rows = await listEnabledKeywords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const target = rows.find((row) => row.keyword.toLowerCase() === arg.toLowerCase() && row.chatId === BigInt(chat.id));
  if (!target) {
    await ctx.reply(`⚠️ 本群没有关键词「${arg}」的规则（用 /listkw 查看）。`);
    return;
  }
  await deleteKeyword(ctx.botId!, target.id);
  invalidateKeywordCache(ctx.botId);
  await ctx.reply(`✅ 已删除关键词「${target.keyword}」的规则。`);
}

/** /listkw — 查看本群关键词规则 */
export async function cmdListKeywords(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "keywords");
  if (gate) {
    await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await ctx.reply("⚠️ 关键词规则按群组维护，请在群组中使用 /listkw。");
    return;
  }
  await ensureGroupOpsTables();
  const rows = await listEnabledKeywords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const local = rows.filter((row) => row.chatId === BigInt(chat.id));
  const global = rows.filter((row) => row.chatId === null);
  if (local.length === 0 && global.length === 0) {
    await ctx.reply("📋 本群暂无关键词规则，管理员可用 /addkw 添加。");
    return;
  }
  const lines = [
    ...local.map(
      (row) => `#${row.id} [${row.matchType}] ${row.keyword} → ${row.replyText.slice(0, 60)}${row.enabled ? "" : "（停用）"}`,
    ),
    ...global.map(
      (row) => `#${row.id} [${row.matchType}] ${row.keyword} → ${row.replyText.slice(0, 60)}（全局）${row.enabled ? "" : "（停用）"}`,
    ),
  ];
  await ctx.reply(`📋 关键词规则\n\n${lines.join("\n")}\n\n删除：/delkw 关键词 或 /delkw #ID`);
}
