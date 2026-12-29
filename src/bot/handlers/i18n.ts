import type { BotTextResolver } from "@/services/bot-messages";
import type { BotContext } from "../context";

/**
 * v4.0.9 i18n 文案取值辅助：机器人发送的每条系统文案都经 ctx.t 按协商语言解析
 * （services/bot-messages.ts 注册表 → bots.config.texts / textsI18n）。
 * 约定：文案为空串 = 管理员配置为「不发送」，replyText 直接跳过。
 */

/** 取当前语言的文案（已渲染通用变量与调用方变量） */
export function botText(ctx: BotContext, key: string, vars: Record<string, unknown> = {}): string {
  const t = ctx.t;
  if (!t) {
    console.error(`[i18n] ctx.t 未注入（bot ${String(ctx.botId)}，key ${key}）`);
    return "";
  }
  return t(key, vars);
}

/** 取 ctx.t 解析函数（传给无更新上下文的服务层发送点）；未注入 = 运行时装配错误，直接抛出 */
export function requireBotText(ctx: BotContext): BotTextResolver {
  if (!ctx.t) {
    throw new Error(`[i18n] ctx.t 未注入（bot ${String(ctx.botId)}）`);
  }
  return ctx.t;
}

/** 回复一条配置文案；配置为空 = 不发送（返回 undefined） */
export async function replyText(
  ctx: BotContext,
  key: string,
  vars: Record<string, unknown> = {},
  other: Parameters<BotContext["reply"]>[1] = {},
) {
  const text = botText(ctx, key, vars);
  if (!text.trim()) return undefined;
  return ctx.reply(text, other);
}
