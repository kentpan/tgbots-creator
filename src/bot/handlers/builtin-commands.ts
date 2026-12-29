import type { Bot } from "grammy";
import type { BotContext } from "../context";
import { adminOnly, isAdmin } from "../filters";
import { mainMenu } from "../menus";
import { cmdStart, cmdHelp, cmdStats, cmdApi } from "./admin";
import { cmdCheckin, cmdPoints, cmdRank, cmdAddPoints } from "./checkin";
import { cmdAddKeyword, cmdDeleteKeyword, cmdListKeywords } from "./keywords";
import { cmdAddBadword, cmdDeleteBadword, cmdListBadwords } from "./moderation";
import { APP_VERSION } from "@/lib/app-version";
import { getGlobalStats } from "@/database/operations";
import { config } from "@/config/settings";
import { BOT_TEXT_DEFAULTS } from "@/services/bot-messages";
import { botText, replyText } from "./i18n";
import type { MenuCommandRegistry, MenuCommandRunner } from "@/services/bot-menu";

/**
 * 官方内置指令真实处理器注册表（v1.1.0）。
 *
 * 每条内置指令都有真实的 grammY 处理逻辑，按使用频率排序（start 最常用），
 * 与「指令管理」内置指令库一一对应：库中启用的指令才会注册到运行中的机器人。
 * 未在注册表中出现的内置条目（管理员自建的内置名）回退为回复其中文介绍。
 */

export interface BuiltinCommandHandler {
  handler: (ctx: BotContext) => Promise<void>;
  /** 仅管理员可用（TGuard config.toml adminIds） */
  adminOnly?: boolean;
  /** 仅私聊可用 */
  privateOnly?: boolean;
  /** 仅群组可用 */
  groupOnly?: boolean;
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

const SHANGHAI_TZ = "Asia/Shanghai";

function formatShanghai(date: Date): string {
  return date.toLocaleString("zh-CN", {
    timeZone: SHANGHAI_TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function isGroupChat(ctx: BotContext): boolean {
  return ctx.chat?.type === "group" || ctx.chat?.type === "supergroup";
}

/** 回复目标用户：要求对目标消息回复使用管理指令 */
function targetFromReply(ctx: BotContext): { id: number; name: string; messageId?: number } | null {
  const replied = ctx.message?.reply_to_message?.from;
  if (replied && !replied.is_bot) {
    const name = [replied.first_name, replied.last_name].filter(Boolean).join(" ") || String(replied.id);
    return { id: replied.id, name, messageId: ctx.message?.reply_to_message?.message_id };
  }
  return null;
}

/** 群组管理指令公共壳：校验群组/目标后执行（usageKey = 该指令用法提示的文案 key） */
async function moderationGuard(
  ctx: BotContext,
  usageKey: string,
): Promise<{ chatId: number; target: { id: number; name: string; messageId?: number } } | null> {
  if (!ctx.chat || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await replyText(ctx, "cmd_mod_group_only");
    return null;
  }
  const target = targetFromReply(ctx);
  if (!target) {
    await replyText(ctx, "cmd_mod_need_reply", { usage: botText(ctx, usageKey) });
    return null;
  }
  return { chatId: ctx.chat.id, target };
}

/** 管理指令文案变量：目标用户名称与 ID */
function targetVars(target: { id: number; name: string }): { target_name: string; target_id: string } {
  return { target_name: target.name, target_id: String(target.id) };
}

function humanizeTelegramError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 160 ? `${message.slice(0, 160)}…` : message;
}

// ---------------------------------------------------------------------------
// 基础指令（全员可用）
// ---------------------------------------------------------------------------

/** /menu — 打开主菜单 */
export async function cmdMenu(ctx: BotContext): Promise<void> {
  // v3.0.2 修复：「消息内嵌按钮」面板关闭（interfaceMenuEnabled=false）时不再发送
  // 菜单提示+内嵌菜单（旧实现无条件发送 —— 用户关掉开关后仍收到带按钮消息的根因）。
  // 文案走配置中心（bots.config.texts.menu_hint），空串 = 不发送。
  if (ctx.interfaceMenuEnabled === false) {
    return;
  }
  const text = ctx.t ? ctx.t("menu_hint") : (ctx.botTexts?.menu_hint ?? BOT_TEXT_DEFAULTS.menu_hint);
  if (!text.trim()) return;
  // @grammyjs/menu 官方约束：Menu 实例只能发给安装它的 bot —— 菜单 bot 实例
  // 优先发自己安装的菜单（ctx.botMenu），主 bot 无 botMenu 注入走全局 mainMenu
  await ctx.reply(text, { reply_markup: ctx.botMenu ?? mainMenu });
}

/** /about — 关于本机器人 */
export async function cmdAbout(ctx: BotContext): Promise<void> {
  await replyText(
    ctx,
    "cmd_about",
    { bot_name: ctx.me.first_name, bot_username: ctx.me.username ? `@${ctx.me.username}` : "", version: APP_VERSION },
    { parse_mode: "MarkdownV2", link_preview_options: { is_disabled: true } },
  );
}

/** /id — 查询当前聊天与用户 ID */
export async function cmdId(ctx: BotContext): Promise<void> {
  const isGroup = ctx.chat?.type === "group" || ctx.chat?.type === "supergroup";
  await replyText(
    ctx,
    "cmd_id",
    {
      user_id: ctx.from ? String(ctx.from.id) : "",
      chat_id: ctx.chat ? String(ctx.chat.id) : "",
      chat_type: ctx.chat?.type ?? "",
      group_title: isGroup ? (ctx.chat?.title ?? "—") : "",
      thread_id: ctx.message?.message_thread_id !== undefined ? String(ctx.message.message_thread_id) : "",
    },
    { parse_mode: "MarkdownV2" },
  );
}

/** /info — 查看用户信息（可回复目标消息） */
export async function cmdInfo(ctx: BotContext): Promise<void> {
  const target = ctx.message?.reply_to_message?.from ?? ctx.from;
  if (!target) {
    await replyText(ctx, "cmd_info_no_user");
    return;
  }
  const vars: Record<string, unknown> = {
    target_id: String(target.id),
    target_name: [target.first_name, target.last_name].filter(Boolean).join(" ") || "—",
    target_username: target.username ? `@${target.username}` : botText(ctx, "cmd_value_none"),
    target_is_bot: botText(ctx, target.is_bot ? "cmd_value_yes" : "cmd_value_no"),
    member_status: "",
  };
  if (ctx.chat && (ctx.chat.type === "group" || ctx.chat.type === "supergroup")) {
    try {
      const member = await ctx.api.getChatMember(ctx.chat.id, target.id);
      const statusKeys: Record<string, string> = {
        creator: "cmd_role_creator",
        administrator: "cmd_role_administrator",
        member: "cmd_role_member",
        restricted: "cmd_role_restricted",
        left: "cmd_role_left",
        kicked: "cmd_role_kicked",
      };
      const statusKey = statusKeys[member.status];
      vars.member_status = statusKey ? botText(ctx, statusKey) : member.status;
    } catch (error) {
      console.warn(`[cmd_info] getChatMember failed for chat ${String(ctx.chat.id)} user ${target.id}:`, error);
      vars.member_status = botText(ctx, "cmd_role_fetch_failed");
    }
  }
  await replyText(ctx, "cmd_info", vars, { parse_mode: "MarkdownV2" });
}

/** /ping — 检测机器人响应延迟 */
export async function cmdPing(ctx: BotContext): Promise<void> {
  const started = Date.now();
  try {
    await ctx.api.getMe();
    const latency = Date.now() - started;
    await replyText(ctx, "cmd_ping", { latency }, { parse_mode: "MarkdownV2" });
  } catch (error) {
    console.warn("[cmd_ping] getMe failed:", error);
    await replyText(ctx, "cmd_ping_fail", { error: humanizeTelegramError(error) });
  }
}

/** /time — 查看服务器时间 */
export async function cmdTime(ctx: BotContext): Promise<void> {
  const now = new Date();
  await replyText(ctx, "cmd_time", { time: formatShanghai(now), timezone: SHANGHAI_TZ }, { parse_mode: "MarkdownV2" });
}

/** /cancel — 取消当前操作 */
export async function cmdCancel(ctx: BotContext): Promise<void> {
  ctx.session = {};
  await replyText(ctx, "cmd_cancel");
}

/** /rules — 查看群规（读取群组描述） */
export async function cmdRules(ctx: BotContext): Promise<void> {
  if (!ctx.chat) {
    await replyText(ctx, "cmd_rules_no_chat");
    return;
  }
  if (!isGroupChat(ctx)) {
    await replyText(ctx, "cmd_rules_group_only");
    return;
  }
  try {
    const chat = await ctx.api.getChat(ctx.chat.id);
    const description = "description" in chat ? String(chat.description ?? "").trim() : "";
    if (description) {
      await replyText(
        ctx,
        "cmd_rules",
        { rules_title: ctx.chat.title ?? botText(ctx, "cmd_rules_default_title"), rules: description },
        { parse_mode: "MarkdownV2" },
      );
    } else {
      await replyText(ctx, "cmd_rules_empty");
    }
  } catch (error) {
    console.warn(`[cmd_rules] getChat failed for chat ${String(ctx.chat.id)}:`, error);
    await replyText(ctx, "cmd_rules_fail", { error: humanizeTelegramError(error) });
  }
}

/** /report — 举报违规消息（转发给群管理员） */
export async function cmdReport(ctx: BotContext): Promise<void> {
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    await replyText(ctx, "cmd_report_group_only");
    return;
  }
  const reported = ctx.message?.reply_to_message;
  if (!reported) {
    await replyText(ctx, "cmd_report_need_reply");
    return;
  }
  const unknownLabel = botText(ctx, "cmd_value_unknown");
  const userLabel = (user: { first_name?: string; last_name?: string; id: number } | undefined) =>
    user ? `${[user.first_name, user.last_name].filter(Boolean).join(" ")} (${user.id})` : unknownLabel;
  const reporterLabel = userLabel(ctx.from);
  const reportedLabel = userLabel(reported.from);
  try {
    const admins = await ctx.api.getChatAdministrators(chat.id);
    let notified = 0;
    for (const admin of admins) {
      if (admin.user.is_bot || admin.user.id === ctx.from?.id) continue;
      try {
        await ctx.api.sendMessage(
          admin.user.id,
          botText(ctx, "cmd_report_admin_notice", {
            chat_title: chat.title,
            reporter: reporterLabel,
            reported: reportedLabel,
          }),
        );
        notified += 1;
      } catch (error) {
        // 管理员私聊不可达时跳过
        console.warn(`[cmd_report] notify admin ${admin.user.id} failed:`, error);
      }
    }
    await replyText(
      ctx,
      notified > 0 ? "cmd_report_done" : "cmd_report_done_no_admin",
      { count: notified },
      { reply_parameters: { message_id: reported.message_id, allow_sending_without_reply: true } },
    );
  } catch (error) {
    console.warn(`[cmd_report] getChatAdministrators failed for chat ${String(chat.id)}:`, error);
    await replyText(ctx, "cmd_report_fail", { error: humanizeTelegramError(error) });
  }
}

// ---------------------------------------------------------------------------
// 管理指令
// ---------------------------------------------------------------------------

/** /admin — 管理面板入口 */
export async function cmdAdminPanel(ctx: BotContext): Promise<void> {
  let baseUrl = "";
  try {
    const { getTelegramRuntimeSettings } = await import("@/services/bot-transport");
    const settings = await getTelegramRuntimeSettings();
    baseUrl = settings.webhookBaseUrl?.trim() ?? "";
  } catch (error) {
    // 设置不可用时提示通用入口
    console.warn("[cmd_admin_panel] read telegram runtime settings failed:", error);
  }
  const panel = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/admin` : botText(ctx, "cmd_admin_panel_default");
  await replyText(
    ctx,
    "cmd_admin_panel",
    { panel },
    { parse_mode: "MarkdownV2", link_preview_options: { is_disabled: true } },
  );
}

/** /settings — 查看机器人当前设置摘要 */
export async function cmdSettings(ctx: BotContext): Promise<void> {
  const vars: Record<string, unknown> = {
    verification_timeout: config.bot.verificationTimeout,
    verification_button: config.bot.verificationButtonText,
    captcha_provider: config.captcha.provider,
    external_api: botText(ctx, config.api.enable ? "cmd_value_enabled" : "cmd_value_disabled"),
    admin_count: config.bot.adminIds.length,
    stats: "",
    total_requests: "",
    approval_rate: "",
  };
  try {
    const stats = await getGlobalStats();
    if (stats) {
      vars.stats = "1";
      vars.total_requests = stats.total_requests;
      vars.approval_rate = stats.approval_rate.toFixed(1);
    }
  } catch (error) {
    // 统计失败不阻塞设置展示
    console.warn("[cmd_settings] getGlobalStats failed:", error);
  }
  await replyText(ctx, "cmd_settings", vars, { parse_mode: "MarkdownV2" });
}

/** /ban — 封禁用户（回复目标消息） */
export async function cmdBan(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_ban");
  if (!guard) return;
  try {
    await ctx.api.banChatMember(guard.chatId, guard.target.id);
    await replyText(ctx, "cmd_ban_done", targetVars(guard.target));
  } catch (error) {
    console.warn(`[cmd_ban] banChatMember failed:`, error);
    await replyText(ctx, "cmd_ban_fail", { error: humanizeTelegramError(error) });
  }
}

/** /unban — 解除封禁 */
export async function cmdUnban(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_unban");
  if (!guard) return;
  try {
    await ctx.api.unbanChatMember(guard.chatId, guard.target.id, { only_if_banned: true });
    await replyText(ctx, "cmd_unban_done", targetVars(guard.target));
  } catch (error) {
    console.warn(`[cmd_unban] unbanChatMember failed:`, error);
    await replyText(ctx, "cmd_unban_fail", { error: humanizeTelegramError(error) });
  }
}

/** /mute — 禁言用户（可选时长，默认 60 分钟） */
export async function cmdMute(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_mute");
  if (!guard) return;
  const argText = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const minutes = Math.min(60 * 24 * 7, Math.max(1, Number(argText) || 60));
  const untilDate = Math.floor(Date.now() / 1000) + minutes * 60;
  try {
    await ctx.api.restrictChatMember(
      guard.chatId,
      guard.target.id,
      {
        can_send_messages: false,
        can_send_audios: false,
        can_send_documents: false,
        can_send_photos: false,
        can_send_videos: false,
        can_send_video_notes: false,
        can_send_voice_notes: false,
        can_send_polls: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false,
      },
      { until_date: untilDate },
    );
    await replyText(ctx, "cmd_mute_done", { ...targetVars(guard.target), minutes });
  } catch (error) {
    console.warn(`[cmd_mute] restrictChatMember failed:`, error);
    await replyText(ctx, "cmd_mute_fail", { error: humanizeTelegramError(error) });
  }
}

/** /unmute — 解除禁言 */
export async function cmdUnmute(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_unmute");
  if (!guard) return;
  try {
    await ctx.api.restrictChatMember(guard.chatId, guard.target.id, {
      can_send_messages: true,
      can_send_audios: true,
      can_send_documents: true,
      can_send_photos: true,
      can_send_videos: true,
      can_send_video_notes: true,
      can_send_voice_notes: true,
      can_send_polls: true,
      can_send_other_messages: true,
      can_add_web_page_previews: true,
      can_change_info: false,
      can_invite_users: true,
      can_pin_messages: false,
      can_manage_topics: false,
    });
    await replyText(ctx, "cmd_unmute_done", targetVars(guard.target));
  } catch (error) {
    console.warn(`[cmd_unmute] restrictChatMember failed:`, error);
    await replyText(ctx, "cmd_unmute_fail", { error: humanizeTelegramError(error) });
  }
}

/** /kick — 踢出用户（封禁后立即解封，用户可重新申请入群） */
export async function cmdKick(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_kick");
  if (!guard) return;
  try {
    await ctx.api.banChatMember(guard.chatId, guard.target.id);
    await ctx.api.unbanChatMember(guard.chatId, guard.target.id);
    await replyText(ctx, "cmd_kick_done", targetVars(guard.target));
  } catch (error) {
    console.warn(`[cmd_kick] ban/unban failed:`, error);
    await replyText(ctx, "cmd_kick_fail", { error: humanizeTelegramError(error) });
  }
}

// 警告计数（进程内存储，重启清零；封禁阈值 3 次）
const globalForWarns = globalThis as unknown as { tguardWarnCounts?: Map<string, number> };
function warnStore(): Map<string, number> {
  if (!globalForWarns.tguardWarnCounts) {
    globalForWarns.tguardWarnCounts = new Map();
  }
  return globalForWarns.tguardWarnCounts;
}

const WARN_BAN_THRESHOLD = 3;

/** /warn — 警告用户（累计 3 次自动封禁） */
export async function cmdWarn(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_warn");
  if (!guard) return;
  const reason = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const key = `${guard.chatId}:${guard.target.id}`;
  const count = (warnStore().get(key) ?? 0) + 1;
  warnStore().set(key, count);
  if (count >= WARN_BAN_THRESHOLD) {
    try {
      await ctx.api.banChatMember(guard.chatId, guard.target.id);
      warnStore().delete(key);
      await replyText(ctx, "cmd_warn_banned", { ...targetVars(guard.target), count, limit: WARN_BAN_THRESHOLD, reason });
    } catch (error) {
      console.warn(`[cmd_warn] banChatMember failed:`, error);
      await replyText(ctx, "cmd_warn_ban_fail", { error: humanizeTelegramError(error) });
    }
    return;
  }
  await replyText(
    ctx,
    "cmd_warn_done",
    { ...targetVars(guard.target), count, limit: WARN_BAN_THRESHOLD, reason },
    { reply_parameters: guard.target.messageId ? { message_id: guard.target.messageId, allow_sending_without_reply: true } : undefined },
  );
}

/** /warns — 查看用户警告次数 */
export async function cmdWarns(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_warns");
  if (!guard) return;
  const count = warnStore().get(`${guard.chatId}:${guard.target.id}`) ?? 0;
  await replyText(ctx, "cmd_warns", { ...targetVars(guard.target), count, limit: WARN_BAN_THRESHOLD });
}

/** /pin — 置顶消息（回复目标消息） */
export async function cmdPin(ctx: BotContext): Promise<void> {
  const guard = await moderationGuard(ctx, "cmd_usage_pin");
  if (!guard || !guard.target.messageId) return;
  try {
    await ctx.api.pinChatMessage(guard.chatId, guard.target.messageId, { disable_notification: true });
    await replyText(ctx, "cmd_pin_done");
  } catch (error) {
    console.warn(`[cmd_pin] pinChatMessage failed:`, error);
    await replyText(ctx, "cmd_pin_fail", { error: humanizeTelegramError(error) });
  }
}

// ---------------------------------------------------------------------------
// 注册表（按使用频率排序）
// ---------------------------------------------------------------------------

export const BUILTIN_COMMAND_REGISTRY: Record<string, BuiltinCommandHandler> = {
  start: { handler: cmdStart },
  help: { handler: cmdHelp },
  menu: { handler: cmdMenu },
  settings: { handler: cmdSettings },
  about: { handler: cmdAbout },
  id: { handler: cmdId },
  info: { handler: cmdInfo },
  ping: { handler: cmdPing },
  time: { handler: cmdTime },
  cancel: { handler: cmdCancel },
  rules: { handler: cmdRules },
  report: { handler: cmdReport },
  admin: { handler: cmdAdminPanel, adminOnly: true },
  stats: { handler: cmdStats, adminOnly: true },
  api: { handler: cmdApi, adminOnly: true, privateOnly: true },
  ban: { handler: cmdBan, adminOnly: true, groupOnly: true },
  unban: { handler: cmdUnban, adminOnly: true, groupOnly: true },
  mute: { handler: cmdMute, adminOnly: true, groupOnly: true },
  unmute: { handler: cmdUnmute, adminOnly: true, groupOnly: true },
  kick: { handler: cmdKick, adminOnly: true, groupOnly: true },
  warn: { handler: cmdWarn, adminOnly: true, groupOnly: true },
  warns: { handler: cmdWarns, adminOnly: true, groupOnly: true },
  pin: { handler: cmdPin, adminOnly: true, groupOnly: true },
  // v3.0.6 群管家套件：签到积分 / 关键词自动回复 / 违规词防护。
  // 权限策略：指令本体不设 adminOnly（群管理员也应可用，中间件只认平台管理员），
  // 管理动作在 handler 内部用 isGroupOpsAdmin 自校验（平台管理员 ∪ Telegram 群管理员）；
  // 功能开关由 resolveGroupOpsGate 按 ctx.botFeature 运行时门禁（未启用 → 优雅提示）。
  checkin: { handler: cmdCheckin },
  points: { handler: cmdPoints },
  rank: { handler: cmdRank },
  addpoints: { handler: cmdAddPoints },
  addkw: { handler: cmdAddKeyword },
  delkw: { handler: cmdDeleteKeyword },
  listkw: { handler: cmdListKeywords },
  addbad: { handler: cmdAddBadword },
  delbad: { handler: cmdDeleteBadword },
  listbad: { handler: cmdListBadwords },
};

/**
 * 注册内置指令（真实生效）。
 * items 提供时按指令库条目注册（与「启用」状态联动），库中存在但注册表未实现的
 * 内置条目 → 回退为回复其中文介绍文本；缺省注册全部官方内置指令。
 *
 * v2.1.10：registry 提供时同步填充菜单「执行指令」按钮的指令运行器注册表 ——
 * 按钮点击与手输 /指令 完全同源（同一 handler 闭包）。adminOnly 指令在
 * bot.command 路径由 adminOnly 中间件校验；菜单按钮回调不经中间件链，
 * runner 内闭包自校验（防普通用户点按钮绕过管理员权限）。
 */
export function registerBuiltinCommandHandlers(
  bot: Bot<BotContext>,
  items?: { name: string; intro?: string; description?: string }[],
  registry?: MenuCommandRegistry,
  wrapRunner?: (name: string, runner: (ctx: BotContext) => Promise<void>) => (ctx: BotContext) => Promise<void>,
): void {
  const list: { name: string; intro?: string; description?: string }[] =
    items ?? Object.keys(BUILTIN_COMMAND_REGISTRY).map((name) => ({ name }));
  for (const item of list) {
    const entry = BUILTIN_COMMAND_REGISTRY[item.name];
    let handler: (ctx: BotContext) => Promise<void>;
    if (!entry) {
      handler = async (ctx) => {
        const intro = item.intro || item.description || botText(ctx, "cmd_intro_fallback");
        await replyText(ctx, "cmd_intro", { command: item.name, intro });
      };
    } else {
      handler = entry.handler;
      if (entry.privateOnly) {
        const wrapped = handler;
        handler = async (ctx) => {
          if (ctx.chat?.type !== "private") {
            await replyText(ctx, "cmd_private_only");
            return;
          }
          await wrapped(ctx);
        };
      }
    }
    const gated = wrapRunner ? wrapRunner(item.name, handler) : handler;
    if (registry) {
      const adminRestricted = entry?.adminOnly === true;
      const runner: MenuCommandRunner = async (ctx) => {
        if (adminRestricted && !isAdmin(ctx.from?.id)) {
          await replyText(ctx as BotContext, "cmd_admin_only");
          return;
        }
        await gated(ctx as BotContext);
      };
      registry.runners.set(item.name, runner);
    }
    if (entry?.adminOnly) {
      bot.command(item.name, adminOnly, gated);
    } else {
      bot.command(item.name, gated);
    }
  }
}
