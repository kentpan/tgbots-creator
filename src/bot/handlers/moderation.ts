import type { Bot } from "grammy";
import type { BotContext } from "../context";
import {
  createBadword,
  deleteBadword,
  ensureGroupOpsTables,
  listEnabledBadwords,
  type BadwordRow,
} from "@/database/operations";
import type { BotFeatureConfig, ModerationFeatureConfig } from "@/services/bot-feature-config";
import { botText, replyText as replyBotText, requireBotText } from "./i18n";
import { resolveGroupOpsGate, isGroupOpsAdmin } from "./checkin";

/**
 * 群管家套件 · 违规词防护（v3.0.6）
 *
 * 管理员在群内维护违规词库（bot_badwords），成员消息命中时按配置动作处置：
 * - delete：删除消息（需机器人「删除消息」管理员权限）
 * - warn  ：群内警告
 * - both  ：删除 + 警告（默认）
 *
 * 管理指令（内置指令库 + 指令菜单勾选，adminOnly + groupOnly）：
 * - /addbad 违规词 [备注]
 * - /delbad 违规词 或 /delbad #id
 * - /listbad 查看本群违规词
 *
 * 匹配规则：默认子串忽略大小写；以 `re:` 前缀的条目按正则匹配。
 * 词库缓存 15 秒（进程内），增删后立即失效。平台管理员与 Telegram 群管理员豁免。
 */

interface BadwordCacheEntry {
  rows: BadwordRow[];
  loadedAt: number;
}

const BADWORD_CACHE_TTL_MS = 15_000;

const globalForBadwords = globalThis as unknown as {
  tguardBadwordCache?: Map<string, BadwordCacheEntry>;
};

function badwordCache(): Map<string, BadwordCacheEntry> {
  if (!globalForBadwords.tguardBadwordCache) {
    globalForBadwords.tguardBadwordCache = new Map();
  }
  return globalForBadwords.tguardBadwordCache;
}

export function invalidateBadwordCache(botId?: bigint): void {
  const cache = badwordCache();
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

function matchBadword(row: BadwordRow, text: string): boolean {
  try {
    if (row.pattern.startsWith("re:")) {
      return new RegExp(row.pattern.slice(3), "i").test(text);
    }
    return text.toLowerCase().includes(row.pattern.toLowerCase());
  } catch {
    console.warn(`[moderation] 违规词正则无效（#${row.id} ${row.pattern}），按字面包含处理`);
    return text.toLowerCase().includes(row.pattern.toLowerCase());
  }
}

async function loadBadwords(botId: bigint, chatId: number): Promise<BadwordRow[]> {
  const key = `${String(botId)}:${String(chatId)}`;
  const cached = badwordCache().get(key);
  if (cached && Date.now() - cached.loadedAt < BADWORD_CACHE_TTL_MS) {
    return cached.rows;
  }
  const rows = await listEnabledBadwords(botId, BigInt(chatId));
  badwordCache().set(key, { rows, loadedAt: Date.now() });
  return rows;
}

function resolveModerationConfig(feature: BotFeatureConfig | undefined): ModerationFeatureConfig | null {
  if (!feature?.moderation?.enabled) return null;
  return feature.moderation;
}

/** 违规词防护消息处理器：仅在功能面板开启的实例上装配（覆盖文本与媒体文案） */
export function registerBadwordModeration(bot: Bot<BotContext>, feature?: BotFeatureConfig): void {
  const config = resolveModerationConfig(feature);
  if (!config) return;
  const handler = async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const text = (ctx.msg?.text ?? ctx.msg?.caption ?? "").trim();
    if (!text || ctx.from?.is_bot) {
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
    if (await isGroupOpsAdmin(ctx)) {
      await next();
      return;
    }
    let rows: BadwordRow[];
    try {
      rows = await loadBadwords(ctx.botId, ctx.chat.id);
    } catch (error) {
      console.warn("[moderation] 加载违规词库失败:", error);
      await next();
      return;
    }
    const hit = rows.find((row) => matchBadword(row, text));
    if (!hit) {
      await next();
      return;
    }
    const offender = ctx.from
      ? `@${ctx.from.username ?? ([ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.id)}`
      : botText(ctx, "bad_offender_fallback");
    let deleted = false;
    if ((config.action === "delete" || config.action === "both") && ctx.msg) {
      try {
        await ctx.api.deleteMessage(ctx.chat.id, ctx.msg.message_id);
        deleted = true;
      } catch {
        // 缺「删除消息」管理员权限时降级为仅警告，绝不打断消息链
      }
    }
    if (config.action === "warn" || config.action === "both") {
      const warnText =
        config.warnText?.trim() ||
        botText(ctx, "bad_warn_default", { offender, action: botText(ctx, deleted ? "bad_action_removed" : "bad_action_logged") });
      const fullWarn = hit.note ? `${warnText}${botText(ctx, "bad_warn_note_suffix", { note: hit.note })}` : warnText;
      if (!fullWarn.trim()) return;
      await ctx
        .reply(fullWarn, {
          link_preview_options: { is_disabled: true },
        })
        .catch((error: unknown) => {
          console.warn(`[moderation] failed to send warning in chat ${String(ctx.chat?.id)}:`, error);
        });
    } else if (!deleted) {
      console.warn(
        `[moderation] 命中违规词但未配置删除权限/动作（chat=${ctx.chat.id} rule=#${hit.id}）`,
      );
    }
    // 命中即消费（消息已删除时必须消费；未删除但已警告同样消费，避免重复处置）
  };
  bot.on("message:text", handler);
  bot.on("message:caption", handler);
}

/** /addbad — 添加违规词（管理员） */
export async function cmdAddBadword(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "moderation");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "bad_group_only_add");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await replyBotText(ctx, "go_admin_only");
    return;
  }
  const raw = typeof ctx.match === "string" ? ctx.match.trim() : "";
  if (!raw) {
    await replyBotText(ctx, "bad_add_usage");
    return;
  }
  const parts = raw.split(/\s+/, 2);
  const pattern = parts[0];
  const note = parts[1] ?? null;
  await ensureGroupOpsTables();
  const row = await createBadword({
    botId: ctx.botId!,
    chatId: BigInt(chat.id),
    pattern,
    note,
  });
  invalidateBadwordCache(ctx.botId);
  await replyBotText(ctx, "bad_add_done", { id: row?.id ?? "?", pattern, note: note ?? "" });
}

/** /delbad — 删除违规词（管理员） */
export async function cmdDeleteBadword(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "moderation");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "bad_group_only_del");
    return;
  }
  if (!(await isGroupOpsAdmin(ctx))) {
    await replyBotText(ctx, "go_admin_only");
    return;
  }
  const arg = typeof ctx.match === "string" ? ctx.match.trim() : "";
  if (!arg) {
    await replyBotText(ctx, "bad_del_usage");
    return;
  }
  await ensureGroupOpsTables();
  if (arg.startsWith("#") || /^\d+$/.test(arg)) {
    const id = BigInt(arg.replace("#", ""));
    const ok = await deleteBadword(ctx.botId!, id);
    invalidateBadwordCache(ctx.botId);
    await replyBotText(ctx, ok ? "bad_del_done" : "bad_del_not_found", { id: String(id) });
    return;
  }
  const rows = await listEnabledBadwords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const target = rows.find(
    (row) => row.chatId === BigInt(chat.id) && row.pattern.toLowerCase() === arg.toLowerCase(),
  );
  if (!target) {
    await replyBotText(ctx, "bad_del_pattern_missing", { pattern: arg });
    return;
  }
  await deleteBadword(ctx.botId!, target.id);
  invalidateBadwordCache(ctx.botId);
  await replyBotText(ctx, "bad_del_pattern_done", { pattern: target.pattern });
}

/** /listbad — 查看本群违规词 */
export async function cmdListBadwords(ctx: BotContext): Promise<void> {
  const gate = resolveGroupOpsGate(ctx, "moderation");
  if (gate) {
    if (gate.trim()) await ctx.reply(gate);
    return;
  }
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyBotText(ctx, "bad_group_only_list");
    return;
  }
  await ensureGroupOpsTables();
  const rows = await listEnabledBadwords(ctx.botId!, BigInt(chat.id), { includeDisabled: true });
  const local = rows.filter((row) => row.chatId === BigInt(chat.id));
  const global = rows.filter((row) => row.chatId === null);
  if (local.length === 0 && global.length === 0) {
    await replyBotText(ctx, "bad_list_empty");
    return;
  }
  const t = requireBotText(ctx);
  const disabled = (row: BadwordRow) => (row.enabled ? "" : "1");
  const lines = [
    ...local.map((row) =>
      t("bad_list_line_local", { id: row.id, pattern: row.pattern, note: row.note ?? "", disabled: disabled(row) }),
    ),
    ...global.map((row) => t("bad_list_line_global", { id: row.id, pattern: row.pattern, disabled: disabled(row) })),
  ];
  await replyBotText(ctx, "bad_list", { lines: lines.join("\n") });
}
