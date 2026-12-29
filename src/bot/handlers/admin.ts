import type { BotContext } from "../context";
import {
  getGlobalStats,
  getGroupSettings,
  getPendingCodeContext,
  listBots,
  isSuperGroupChatId,
} from "@/database/operations";
import { resolveJoinVerifyChannel } from "@/services/join-verify";
import { acquireStableGroupInviteLink } from "@/services/invite-link";
import { formatBeijingDateTime } from "@/utils/datetime";
import { config } from "@/config/settings";
import { adminOnly } from "../filters";
import { mainMenu } from "../menus";
import { InlineKeyboard } from "grammy";
import { htmlEscape } from "@/utils/html";
import { BOT_DEFAULT_LOCALE, BOT_TEXT_DEFAULTS, renderBotTextVars } from "@/services/bot-messages";
import { botText, replyText, requireBotText } from "./i18n";

/**
 * /start —— 三段式入口（v1.1.3）：
 * ① 深链 /start join_<chatId>：回复「申请加入群组」按钮（入群申请链接，需机器人审批）。
 *    这是买家从站外进入的唯一推荐入口：先启动机器人 → 私聊可达 → 申请加群 → 私聊验证 → 审批入群，
 *    全程群内零消息。
 * ② 有未完成的验证会话：重发验证提示（覆盖「申请加群时还没点开始」的用户，
 *    之前私聊不可达，现在点了开始即可继续验证，无需重新申请）。
 * ③ 默认欢迎语。
 */
export async function cmdStart(ctx: BotContext): Promise<void> {
  // bot.command 注册下 ctx.match = 「/start」之后的原始参数（深链 t.me/bot?start=join_x → "join_x"）
  const payload = typeof ctx.match === "string" ? ctx.match.trim() : "";

  if (payload.startsWith("join_")) {
    const rawChatId = payload.slice("join_".length);
    let chatId: bigint;
    try {
      chatId = BigInt(rawChatId);
    } catch (error) {
      console.warn(`[cmd_start] invalid join payload "${payload}":`, error);
      await replyText(ctx, "join_link_invalid");
      return;
    }
    const settings = await getGroupSettings(chatId);
    if (!settings || settings.enabled === false) {
      await replyText(ctx, "join_group_disabled");
      return;
    }
    // v2.0.12：基础群不支持 creates_join_request 邀请链接（Telegram 限制），
    // 自动回退普通链接（买家点链接直接进群 → chat_member 补验证私聊发码）
    // v2.0.14：不再每次 /start 都新建一条链接（旧实现买家每点一次深链就多一条
    // 链接，且与一键部署保存的链接不一致）—— 统一走规范链接管道：优先复用
    // 一键部署保存的链接（editChatInviteLink 存活探测，死链自动重建并落库），
    // 保证买家拿到的永远与部署面板展示的是同一条有效链接。
    const superGroup = isSuperGroupChatId(chatId);
    let inviteLink: string | null;
    try {
      const bots = await listBots();
      const botRow = bots.find((item) => item.enabled && item.token === ctx.api.token);
      const acquired = await acquireStableGroupInviteLink({
        api: ctx.api,
        chatId,
        superGroup,
        requireApproval: settings.requireApproval,
        botId: botRow?.id ?? null,
        meta: { chat_title: settings.chatTitle ?? null },
      });
      inviteLink = acquired.invite_link;
    } catch (error) {
      console.error("cmdStart: acquire invite link failed:", error);
      await replyText(ctx, "join_link_failed");
      return;
    }
    if (!inviteLink) {
      await replyText(ctx, "join_link_unavailable");
      return;
    }
    const title = settings.chatTitle ?? botText(ctx, "join_default_group_title");
    // v2.0.12 三态验证渠道文案：群内模式（超级群 auto/显式 group）申请后自动进群、群内按钮验证；
    // 私聊模式保持 v1.1.3 文案（私聊提示、群内零消息）；基础群提示直连入群补验证
    // v3.0.3：与运行时 bootstrap 同一实现（申请链接 = 申请制入群，requestType=telegram）
    const flowLines = botText(
      ctx,
      resolveJoinVerifyChannel(settings, chatId, "telegram") === "group" ? "join_apply_flow_group" : "join_apply_flow_private",
    );
    const applyText = botText(ctx, "join_apply_message", { title, flow: flowLines });
    const buttonLabel = botText(ctx, "join_apply_button");
    const markup = buttonLabel.trim() ? new InlineKeyboard().url(buttonLabel, inviteLink) : undefined;
    if (!applyText.trim() && !markup) return;
    await ctx.reply(applyText.trim() ? applyText : "\u200b", {
      ...(markup ? { reply_markup: markup } : {}),
    });
    return;
  }

  if (ctx.from && !ctx.from.is_bot) {
    const pending = await getPendingCodeContext(BigInt(ctx.from.id));
    if (pending) {
      // v1.1.7 code_self：重发含验证码的完整提示（验证码随会话落库，重发同一码，
      // 与首次发送文案一致）；code_api 仍走原提示（验证码在用户手里/外部系统）
      if (pending.session.method === "code_self" && pending.session.expectedCode) {
        // v3.0.3：提示文案置空 = 不发送（与 bootstrap 语义一致）
        const selfPrompt = (pending.settings?.promptText ?? botText(ctx, "group_prompt_default")).trim();
        if (!selfPrompt) return;
        const { sendCodeSelfPrompt } = await import("../verification-prompt");
        await sendCodeSelfPrompt(ctx.api, ctx.from.id, {
          promptText: selfPrompt,
          t: requireBotText(ctx),
          code: pending.session.expectedCode,
          expiresAt: pending.session.expiresAt,
          contextLabel: "/start resend",
        });
        return;
      }
      const promptText = (pending.settings?.promptText ?? botText(ctx, "group_prompt_default")).trim();
      // /start 可能在群里输入，有 pending 会话时仍只向用户私聊发送提示。
      // 私聊不受群隐私模式限制，用户直接发送文本即可，无需 force_reply。
      // v3.0.3：提示正文 = 群组「提示文案」整条发送（已合并输码引导），置空 = 不发送。
      if (!promptText) return;
      await ctx.api.sendMessage(
        ctx.from.id,
        promptText,
        { link_preview_options: { is_disabled: true } },
      );
      return;
    }
  }

  // v3.0.2 文案配置中心：/start 各分支文案全部走 bots.config.texts（管理端文本框
  // 默认回填当前生效值）；文案值为空串 = 不发送该文本。旧 welcomeText 字段继续兼容
  // 且优先于 texts.start_welcome（同一编辑框的存储位）。
  // v3.0.3：所有文案发送前统一做变量插值（{{bot_name}}/{{bot_username}}/{{chat_title}}）。
  const meVars = {
    bot_name: ctx.me?.first_name ?? "",
    bot_username: ctx.me?.username ? `@${ctx.me.username}` : "",
    chat_title: ctx.chat && "title" in ctx.chat ? (ctx.chat.title ?? "") : "",
  };
  const legacyTextVars = {
    botName: ctx.me?.first_name ?? null,
    botUsername: ctx.me?.username ?? null,
    chatTitle: ctx.chat && "title" in ctx.chat ? (ctx.chat.title ?? null) : null,
  };
  const configuredWelcome = ctx.startWelcomeText?.trim();
  // 旧 welcomeText 字段（单语言）继续兼容且优先；v4.0.9：其他语言仅在管理端为该语言
  // 显式配置了 start_welcome（textsI18n）时才按语言取值，否则沿用旧欢迎语（保持既有行为）
  const locale = ctx.locale ?? BOT_DEFAULT_LOCALE;
  const hasLocaleWelcome =
    locale !== BOT_DEFAULT_LOCALE && typeof ctx.botTextsI18n?.[locale]?.start_welcome === "string";
  const welcomeTemplate =
    configuredWelcome && !hasLocaleWelcome
      ? renderBotTextVars(configuredWelcome, legacyTextVars)
      : ctx.t
        ? ctx.t("start_welcome", meVars)
        : renderBotTextVars(ctx.botTexts?.start_welcome ?? BOT_TEXT_DEFAULTS.start_welcome ?? "", legacyTextVars);
  const markup =
    ctx.interfaceKeyboardMode && ctx.customKeyboard
      ? ctx.customKeyboard
      : ctx.interfaceMenuEnabled === false
        ? undefined
        : ctx.botMenu ?? mainMenu;
  if (welcomeTemplate.trim()) {
    await ctx.reply(welcomeTemplate, {
      ...(markup ? { reply_markup: markup } : {}),
      link_preview_options: { is_disabled: true },
    });
    return;
  }

  // 欢迎文案为空：内嵌菜单开启 → 只发菜单提示+菜单；键盘模式 → 只发键盘；全关 → 不发文本
  if (ctx.interfaceMenuEnabled === false) {
    await replyText(ctx, "start_no_menu", meVars);
    return;
  }
  if (ctx.interfaceKeyboardMode && ctx.customKeyboard) {
    const text = botText(ctx, "start_keyboard", meVars).trim();
    // 键盘模式必须把键盘发出去：文案置空时用零宽字符承载键盘
    await ctx.reply(text || "\u200b", { reply_markup: ctx.customKeyboard });
    return;
  }
  const menuHint = botText(ctx, "menu_hint", meVars).trim();
  if (menuHint) {
    await ctx.reply(menuHint, {
      // @grammyjs/menu 官方约束：Menu 实例只能发给安装它的 bot —— 菜单 bot 实例
      // 优先发自己安装的菜单（ctx.botMenu），主 bot 无 botMenu 注入走全局 mainMenu
      reply_markup: ctx.botMenu ?? mainMenu,
    });
  }
}

/** 机器人自身信息变量（{{bot_name}} / {{bot_username}} / {{chat_title}}） */
function meVarsFor(ctx: BotContext): Record<string, string> {
  return {
    bot_name: ctx.me?.first_name ?? "",
    bot_username: ctx.me?.username ? `@${ctx.me.username}` : "",
    chat_title: ctx.chat && "title" in ctx.chat ? (ctx.chat.title ?? "") : "",
  };
}

export async function cmdHelp(ctx: BotContext): Promise<void> {
  // v3.0.2：/help 文案走配置中心（空串 = 不发送）；v3.0.3 支持变量插值
  const text = ctx.t
    ? ctx.t("help_text", meVarsFor(ctx)).trim()
    : renderBotTextVars(ctx.botTexts?.help_text ?? BOT_TEXT_DEFAULTS.help_text ?? "", {
        botName: ctx.me?.first_name ?? null,
        botUsername: ctx.me?.username ?? null,
        chatTitle: ctx.chat && "title" in ctx.chat ? (ctx.chat.title ?? null) : null,
      }).trim();
  if (!text) return;
  await ctx.reply(text, {
    link_preview_options: { is_disabled: true },
  });
}

// v2.0.13：机器人消息内时间统一北京时间（服务器时区为 UTC，用户在国内）
function formatDateTime(date: Date): string {
  return formatBeijingDateTime(date);
}

function formatRate(rate: number): string {
  return rate.toFixed(1);
}

export async function cmdStats(ctx: BotContext): Promise<void> {
  try {
    const stats = await getGlobalStats();

    if (!stats) {
      await replyText(ctx, "cmd_stats_unavailable", {}, { parse_mode: "MarkdownV2" });
      return;
    }

    await replyText(
      ctx,
      "cmd_stats",
      {
        updated: formatDateTime(new Date()),
        total_requests: stats.total_requests,
        approved: stats.approved,
        rejected: stats.rejected,
        pending: stats.pending,
        expired: stats.expired,
        approval_rate: formatRate(stats.approval_rate),
        today_total: stats.today_total,
        today_approved: stats.today_approved,
        today_approval_rate: formatRate(stats.today_approval_rate),
      },
      { parse_mode: "MarkdownV2" },
    );
  } catch (error) {
    console.error("Error in stats command:", error);
    await replyText(ctx, "cmd_stats_fail", {}, { parse_mode: "MarkdownV2" });
  }
}

export async function cmdApi(ctx: BotContext): Promise<void> {
  if (ctx.chat?.type !== "private") {
    await replyText(ctx, "cmd_api_private_only");
    return;
  }

  try {
    const apiConfig = config.api;
    if (apiConfig.enable) {
      await replyText(ctx, "cmd_api_enabled", { base_url: apiConfig.baseUrl, api_key: apiConfig.apiKey }, { parse_mode: "MarkdownV2" });
    } else {
      await replyText(ctx, "cmd_api_disabled", {}, { parse_mode: "MarkdownV2" });
    }
  } catch (error) {
    console.error("Error in api command:", error);
    await replyText(ctx, "cmd_api_fail", {}, { parse_mode: "MarkdownV2" });
  }
}

export function setupAdminHandlers(bot: import("grammy").Bot<BotContext>): void {
  bot.command("start", cmdStart);
  bot.command("help", cmdHelp);
  bot.command("stats", adminOnly, cmdStats);
  bot.command("api", adminOnly, cmdApi);
}
