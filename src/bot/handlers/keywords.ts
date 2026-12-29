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
import { botText, replyText as replyBotText, requireBotText } from "./i18n";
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

function renderKeywordReply(reply: string, ctx: BotContext, nameFallback: string): string {
  const name = ctx.from ? [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") : "";
  return reply
    .replaceAll("{{name}}", name || nameFallback)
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
    await ctx.reply(renderKeywordReply(hit.replyText, ctx, botText(ctx, "kw_name_fallback")), {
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
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "kw_group_only_add");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await replyBotText(ctx, "go_admin_only");
    return;
  }
  const raw = typeof ctx.match === "string" ? ctx.match.trim() : "";
  if (!raw) {
    // 用法说明中的 {{name}} 等是字面量，传入同名变量保留原样
    await replyBotText(ctx, "kw_add_usage", { name: "{{name}}", id: "{{id}}", chat: "{{chat}}" });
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
    await replyBotText(ctx, "kw_add_missing_reply");
    return;
  }
  const keyword = rest.slice(0, separatorIndex).trim();
  const replyText = rest.slice(separatorIndex + 1).trim();
  if (!keyword || !replyText) {
    await replyBotText(ctx, "kw_add_empty");
    return;
  }
  if (matchType === "regex") {
    try {
      new RegExp(keyword, "i");
    } catch {
      await replyBotText(ctx, "kw_add_bad_regex");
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
  await replyBotText(ctx, "kw_add_done", {
    id: row?.id ?? "?",
    keyword,
    match: matchType,
    reply: replyText.slice(0, 200),
  });
}

/** /delkw — 删除关键词规则（管理员） */
export async function cmdDeleteKeyword(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "keywords");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "kw_group_only_del");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await replyBotText(ctx, "go_admin_only");
    return;
  }
  const arg = (typeof ctx.match === "string" ? ctx.match.trim() : "");
  if (!arg) {
    await replyBotText(ctx, "kw_del_usage");
    return;
  }
  await ensureGroupOpsTables();
  if (arg.startsWith("#") || /^\d+$/.test(arg)) {
    const id = BigInt(arg.replace("#", ""));
    const ok = await deleteKeyword(ctx.botId!, id);
    invalidateKeywordCache(ctx.botId);
    await replyBotText(ctx, ok ? "kw_del_done" : "kw_del_not_found", { id: String(id) });
    return;
  }
  const rows = await listEnabledKeywords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const target = rows.find((row) => row.keyword.toLowerCase() === arg.toLowerCase() && row.chatId === BigInt(chat.id));
  if (!target) {
    await replyBotText(ctx, "kw_del_keyword_missing", { keyword: arg });
    return;
  }
  await deleteKeyword(ctx.botId!, target.id);
  invalidateKeywordCache(ctx.botId);
  await replyBotText(ctx, "kw_del_keyword_done", { keyword: target.keyword });
}

/** /listkw — 查看本群关键词规则 */
export async function cmdListKeywords(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "keywords");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "kw_group_only_list");
    return;
  }
  await ensureGroupOpsTables();
  const rows = await listEnabledKeywords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const local = rows.filter((row) => row.chatId === BigInt(chat.id));
  const global = rows.filter((row) => row.chatId === null);
  if (local.length === 0 && global.length === 0) {
    await replyBotText(ctx, "kw_list_empty");
    return;
  }
  const t = requireBotText(ctx);
  const line = (row: KeywordRow, isGlobal: boolean) =>
    t("kw_list_line", {
      id: row.id,
      match: row.matchType,
      keyword: row.keyword,
      reply: row.replyText.slice(0, 60),
      global: isGlobal ? "1" : "",
      disabled: row.enabled ? "" : "1",
    });
  const lines = [...local.map((row) => line(row, false)), ...global.map((row) => line(row, true))];
  await replyBotText(ctx, "kw_list", { lines: lines.join("\n") });
}
