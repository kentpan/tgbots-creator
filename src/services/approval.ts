import { Bot, GrammyError, InlineKeyboard, type Api } from "grammy";
import { config } from "@/config/settings";
import { telegramBotClientOptions } from "@/lib/telegram/transport";
import {
  getActiveBotForChat,
  getJoinRequestByToken,
  approveJoinRequest,
  getVerificationSession,
  getGroupSettings,
  isSuperGroupChatId,
} from "@/database/operations";
import { escapeMarkdownV2 } from "@/utils/markdown";
import { htmlEscape, userMentionHTML } from "@/utils/html";
import {
  BOT_DEFAULT_LOCALE,
  createBotTextResolver,
  parseBotTexts,
  parseBotTextsI18n,
  renderBotTextVars,
  type BotTextResolver,
  type BotTextSource,
  type BotTextVars,
} from "./bot-messages";
import { resolveJoinVerifyChannel } from "@/services/join-verify";

const TELEGRAM_ERRORS: Record<string, string> = {
  user_not_found: "用户不存在",
  chat_not_found: "群组不存在",
  request_not_found: "加群申请在Telegram中不存在",
  bot_not_member: "机器人不是群组成员",
  not_enough_rights: "机器人权限不足",
  deactivated: "用户已注销",
};

/** Telegram 幂等容错信号（v2.1.1）：申请已不存在 / 用户已是群成员 —— 按预期结果处理，绝不当作失败 */
export function isTelegramRequestAlreadyHandled(error: unknown): "already_participant" | "request_gone" | null {
  if (!(error instanceof GrammyError)) return null;
  const text = (error.description || error.message || "").toLowerCase();
  if (text.includes("user_already_participant")) return "already_participant";
  if (text.includes("request_not_found") || text.includes("request to join chat not found")) {
    return "request_gone";
  }
  return null;
}

export class ApprovalResult {
  constructor(
    public readonly success: boolean,
    public readonly error: string | null = null,
  ) {}
}

const globalForBot = globalThis as unknown as { tguardBot?: Bot };

/** 调用场景上下文：主 bot token 缺失时抛错必须携带的定位信息 */
export interface BotResolutionContext {
  scenario: string;
  chatId: bigint;
  userId: bigint;
}

export function getBot(context?: BotResolutionContext): Bot {
  const token = config.bot.token.trim();
  if (!token) {
    const where = context
      ? `；场景=${context.scenario}，chatId=${context.chatId}，userId=${context.userId}`
      : "";
    throw new Error(
      `主 bot token 未配置（config.toml [bot].token 为空），无法执行 Telegram 操作${where}`,
    );
  }
  if (!globalForBot.tguardBot) {
    globalForBot.tguardBot = new Bot(token, telegramBotClientOptions());
  }
  return globalForBot.tguardBot;
}

/**
 * 按群解析受理 bot 实例（FIX-B 跨 token 审批缺陷修复）：
 * 用户经菜单 bot（bots 表，如 @groups_dog_bot）申请加群时，加群审批/拒绝/私聊欢迎语
 * 必须由「该群绑定的启用 bot」执行；此前固定用主 bot（config.toml token），主 bot 无 token
 * 或不在群内时审批永远失败。
 *
 * 解析顺序（v2.1.1 重构）：
 * 1. **事件接收 bot（eventApi，收到本次 Telegram 更新的机器人实例）** —— 加群申请/验证码
 *    输入都是特定 bot 收到的实时事件：它必然在群内且为管理员（Telegram 只向群内管理员
 *    推送 chat_join_request/chat_member），用它执行审批/禁言/踢出最可靠；
 * 2. group_bot_admins × bots 联查该群绑定的启用 bot（getActiveBotForChat，updated_time 最新），
 *    Bot 实例复用 telegram-sync 的 botByToken（Map<token, Bot> 缓存，仅调用 .api，不启动轮询）；
 * 3. 无绑定 / token 为空 → 回落主 bot getBot()（保持旧行为兼容）；
 * 4. 主 bot 也无 token → getBot() 抛出带场景/chatId/userId 的错误（禁止吞错、禁止静默跳过）。
 *
 * v2.1.1 根因修复：旧实现无 eventApi 概念，群组绑定缺失时直接回落主 bot —— edge 部署
 * 未配置主 bot token 时 getBot() 抛错 → 加群申请审批失败 → 群内验证静默回落私聊、
 * 私聊验证「输入验证码后不真实进群」（autoApproveUser 同一断点）。事件接收 bot 优先后
 * 全链路不再依赖绑定行与主 bot token。
 */
async function resolveBotForChat(
  scenario: string,
  chatId: bigint,
  userId: bigint,
  eventApi?: Api,
): Promise<Bot> {
  if (eventApi) {
    // 事件接收 bot：包装为轻量 Bot 形态（仅用 .api；telegram-sync 的 botByToken 缓存外实例）
    return { api: eventApi } as Bot;
  }
  const binding = await getActiveBotForChat(chatId);
  const boundToken = binding?.token.trim() ?? "";
  if (binding && boundToken) {
    const { botByToken } = await import("./telegram-sync");
    return botByToken(boundToken);
  }
  if (binding) {
    console.warn(
      `[approval] chat ${chatId} 的受理 bot #${String(binding.botId)} token 为空，回落主 bot（场景=${scenario}）`,
    );
  }
  return getBot({ scenario, chatId, userId });
}

export async function closeBot(): Promise<void> {
  if (globalForBot.tguardBot) {
    globalForBot.tguardBot = undefined;
  }
}

export function describeTelegramError(error: unknown): string | null {
  let message = "";
  if (error instanceof GrammyError) {
    // 代理返回的响应可能不是标准 Telegram 错误体（如 {"ok":false,"error":"unknown_route"}
    // 或网关 401/HTML 页），此时 grammY 构造的 GrammyError.description 为 undefined ——
    // 直接 .toLowerCase() 会抛 TypeError，进而让调用方 catch 块再次抛错（HTTP 500）。
    message = String(error.description ?? error.message ?? "").toLowerCase();
  } else if (error instanceof Error) {
    message = String(error.message ?? "").toLowerCase();
  }
  for (const [fragment, text] of Object.entries(TELEGRAM_ERRORS)) {
    if (message.includes(fragment)) {
      return text;
    }
  }
  return null;
}

export async function dismissJoinRequest(chatId: bigint, userId: bigint, eventApi?: Api): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("dismissJoinRequest", chatId, userId, eventApi);
    await bot.api.declineChatJoinRequest(Number(chatId), Number(userId));
    console.log(`Dismissed join request: user ${userId} for chat ${chatId}`);
    return true;
  } catch (error) {
    // v2.1.1：申请已不存在（已被 TG 客户端处理/用户已撤回）= 语义上已拒绝，按成功处理
    if (isTelegramRequestAlreadyHandled(error) === "request_gone") {
      console.log(`Join request already gone on Telegram side: user ${userId} for chat ${chatId}`);
      return true;
    }
    if (error instanceof GrammyError && error.error_code === 400) {
      const reason = describeTelegramError(error) ?? "Telegram API错误";
      console.warn(`Skip dismiss for user ${userId} (chat ${chatId}): ${reason} (${error.description})`);
      return false;
    }
    const reason = describeTelegramError(error) ?? "Telegram API错误";
    console.warn(`Skip dismiss for user ${userId} (chat ${chatId}): ${reason}`);
    return false;
  }
}

/**
 * 踢出未验证成员（v1.1.3，直连入群防线）：ban + unban = 仅移出群组（不封禁），
 * 用户之后仍可通过入群申请链接重新申请。需要机器人拥有「封禁用户」管理员权限。
 */
export async function kickUnverifiedMember(chatId: bigint, userId: bigint, eventApi?: Api): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("kickUnverifiedMember", chatId, userId, eventApi);
    await bot.api.banChatMember(Number(chatId), Number(userId));
    await bot.api.unbanChatMember(Number(chatId), Number(userId), { only_if_banned: true });
    console.log(`Kicked unverified member: user ${userId} from chat ${chatId}`);
    return true;
  } catch (error) {
    const reason = describeTelegramError(error) ?? "Telegram API错误";
    console.warn(`Failed to kick unverified user ${userId} (chat ${chatId}): ${reason}`);
    return false;
  }
}

/**
 * 验证超时通知（v1.1.4）：清理任务把过期会话处理掉（拒绝申请/移出群组）后，
 * 私聊告知用户结果并附「申请加群」按钮（creates_join_request，与验证失效同款），
 * 用户点击即可重新发起加群申请 → 全新验证流程。
 *
 * 与失效文案同一交互形态（见 code-input.ts failed_expired 分支）；
 * 私聊发送失败（用户未启动 bot / 已拉黑）直接向上抛出，由调用方按目标逐条完整记录，
 * 绝不静默吞错，也不影响其他过期目标的处理。
 *
 * v2.0.7 直连入群踢出开关（默认关闭）：开关关闭时直连用户超时后仍保留在群组中，
 * options.kicked=false —— 私聊文案改为「仍保留在群组中」且不再附「申请加群」按钮
 * （用户仍在群内，无需重新申请；重新申请按钮仅在确实被移出/拒绝时才有意义）。
 */
export async function notifyVerificationExpired(
  chatId: bigint,
  userId: bigint,
  requestType: string,
  groupActionOk: boolean,
  /** v2.0.5 群内验证模式：用户在群内已被批准入群，超时动作是「移出群组」而非「拒绝申请」 */
  groupChannel = false,
  /** v2.0.7：成员是否已被移出群组（直连用户开关关闭时为 false，保留在群内） */
  options?: { kicked?: boolean; t?: BotTextResolver },
): Promise<void> {
  const bot = await resolveBotForChat("verificationExpiredNotice", chatId, userId);
  const kicked = options?.kicked ?? true;
  // v4.0.9：文案按用户语言解析；超时清理任务没有更新上下文时按默认语言（中文）
  const t = options?.t ?? (await loadApprovalTextContext(chatId)).resolver();

  // 直连用户未被移出（kick_direct_joins 关闭）：仅告知验证失效，无按钮
  if (!kicked && requestType === "direct") {
    const stayText = t("join_timeout_stay");
    if (stayText.trim()) await bot.api.sendMessage(Number(userId), stayText);
    console.log(
      `Verification timeout notice sent to user ${userId} for chat ${chatId} (stayed in group, no button)`,
    );
    return;
  }

  const invite = await bot.api.createChatInviteLink(Number(chatId), {
    creates_join_request: true,
    name: "TGuard 加群验证",
  });
  const actionKey =
    requestType === "direct"
      ? groupActionOk
        ? "join_timeout_kicked"
        : "join_timeout_qualification_expired"
      : groupChannel
        ? groupActionOk
          ? "join_timeout_kicked"
          : "join_timeout_qualification_expired"
        : groupActionOk
          ? "join_timeout_request_rejected"
          : "join_timeout_request_expired";
  const timeoutText = t("join_timeout_message", { action: t(actionKey) });
  const buttonLabel = t("join_reapply_button");
  await bot.api.sendMessage(Number(userId), timeoutText.trim() ? timeoutText : "\u200b", {
    reply_markup: new InlineKeyboard().url(buttonLabel, invite.invite_link),
  });
  console.log(`Verification timeout notice sent to user ${userId} for chat ${chatId}`);
}

/**
 * 解析「前往群组」按钮链接（v2.1.5，私聊验证通过后自动引导进入群组）：
 * - 公开群（有 username）→ t.me/username（零 API 调用）；
 * - 私有群 → 规范邀请链接管道 acquireStableGroupInviteLink（优先复用一键部署
 *   保存的链接并做存活探测，绝不每次新建链接造成链接泛滥）；
 * - 全部失败 → 返回 null（欢迎语不带按钮，不影响验证成功主流程）。
 *
 * Telegram Bot API 无任何「强制客户端跳转到某会话」的能力，官方标准做法就是
 * 邀请链接按钮 —— 已批准成员点开链接即直达群组（显示「打开群组」而非申请入群）。
 */
async function resolveGroupJumpUrl(bot: Bot, chatId: bigint): Promise<string | null> {
  try {
    const chatInfo = await bot.api.getChat(Number(chatId));
    if ("username" in chatInfo && typeof chatInfo.username === "string" && chatInfo.username) {
      return `https://t.me/${chatInfo.username}`;
    }
  } catch (error) {
    console.warn(`Could not fetch chat info for group jump URL (chat ${chatId}):`, error);
  }
  try {
    const { acquireStableGroupInviteLink } = await import("./invite-link");
    const [binding, settings] = await Promise.all([
      getActiveBotForChat(chatId),
      getGroupSettings(chatId),
    ]);
    const acquired = await acquireStableGroupInviteLink({
      api: bot.api,
      chatId,
      superGroup: isSuperGroupChatId(chatId),
      requireApproval: settings?.requireApproval ?? true,
      botId: binding?.botId ?? null,
    });
    return acquired.invite_link;
  } catch (error) {
    console.warn(`Could not acquire invite link for group jump URL (chat ${chatId}):`, error);
    return null;
  }
}

/**
 * v3.0.3 文案变量/配置取值：群标题 + 受理机器人名称/用户名 + bots.config.texts / textsI18n
 *（审批链路低频事件，点查成本可忽略）。
 * v4.0.9：resolver(locale) 按指定语言创建文案解析函数（缺省 = 默认语言中文）。
 */
async function loadApprovalTextContext(chatId: bigint): Promise<{
  vars: BotTextVars;
  texts: Record<string, string>;
  source: BotTextSource;
  resolver: (locale?: string) => BotTextResolver;
}> {
  const vars: BotTextVars = {};
  const source: BotTextSource = { texts: {}, textsI18n: {} };
  try {
    const settings = await getGroupSettings(chatId);
    vars.chatTitle = settings?.chatTitle ?? null;
  } catch (error) {
    // 群标题缺失 = {{chat_title}} 保留占位
    console.warn(`[approval] load group settings failed for chat ${String(chatId)}:`, error);
  }
  try {
    const binding = await getActiveBotForChat(chatId);
    if (binding?.botId) {
      const { getBot } = await import("@/database/operations");
      const botRow = await getBot(binding.botId);
      if (botRow) {
        vars.botName = botRow.name;
        vars.botUsername = botRow.username ?? null;
        try {
          const parsed = JSON.parse(botRow.config || "{}") as { texts?: unknown; textsI18n?: unknown };
          source.texts = parseBotTexts(parsed.texts);
          source.textsI18n = parseBotTextsI18n(parsed.textsI18n);
        } catch (error) {
          // 坏配置按未配置处理
          console.warn(`[approval] bot #${String(binding.botId)} config JSON parse failed:`, error);
        }
      }
    }
  } catch (error) {
    // 机器人信息缺失 = {{bot_name}}/{{bot_username}} 保留占位
    console.warn(`[approval] load bot binding failed for chat ${String(chatId)}:`, error);
  }
  const baseVars = {
    bot_name: vars.botName ?? "",
    bot_username: vars.botUsername ? `@${vars.botUsername}` : "",
    chat_title: vars.chatTitle ?? "",
  };
  return {
    vars,
    texts: source.texts,
    source,
    resolver: (locale = BOT_DEFAULT_LOCALE) => createBotTextResolver(source, locale, baseVars),
  };
}

async function sendWelcomeMessage(
  bot: Bot,
  chatId: bigint,
  userId: bigint,
  recipientChatId: number = Number(userId),
  /** v4.0.9 i18n：按用户语言解析文案；未传时按默认语言（中文） */
  t?: BotTextResolver,
): Promise<void> {
  try {
    // v3.0.3：祝贺文案走文案配置中心（bots.config.texts.dm_join_success），支持
    // {{bot_name}}/{{bot_username}}/{{chat_title}} 变量；置空 = 不发送（按钮随之不发）。
    const context = await loadApprovalTextContext(chatId);
    const { vars } = context;
    const chatInfo = await bot.api.getChat(Number(chatId));
    if (vars.chatTitle === undefined) {
      vars.chatTitle = "title" in chatInfo && chatInfo.title ? chatInfo.title : null;
    } else if ("title" in chatInfo && chatInfo.title) {
      vars.chatTitle = chatInfo.title;
    }
    // 群标题以实时读取为准（原文案变量语义不变）
    const resolve = t ?? context.resolver();
    const text = renderBotTextVars(resolve("dm_join_success"), { chatTitle: vars.chatTitle }).trim();
    if (!text) return;
    // v2.1.5：附「🚀 前往群组」按钮 —— 验证通过后用户无需翻找群组，一键直达
    const jumpUrl = await resolveGroupJumpUrl(bot, chatId);
    await bot.api.sendMessage(
      recipientChatId,
      text,
      {
        ...(jumpUrl
          ? { reply_markup: new InlineKeyboard().url(resolve("join_go_to_group_button"), jumpUrl) }
          : {}),
      },
    );
  } catch (error) {
    console.warn(`Could not send welcome message to ${userId}:`, error);
  }
}

export async function autoApproveUser(
  verificationToken: string,
  eventApi?: Api,
  notificationChatId?: number,
  /** v4.0.9 i18n：按用户语言解析欢迎文案 */
  t?: BotTextResolver,
): Promise<ApprovalResult> {
  try {
    const joinRequest = await getJoinRequestByToken(verificationToken);
    if (!joinRequest) {
      console.error(`Join request not found for token: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(false, "加群申请不存在");
    }

    if (joinRequest.status !== "pending") {
      console.warn(`Join request already processed: ${joinRequest.status}`);
      return new ApprovalResult(false, `申请已处理：${joinRequest.status}`);
    }

    if (joinRequest.chatId === 0n) {
      console.warn("Cannot approve request with chat_id=0 (API request without chat)");
      return new ApprovalResult(false, "无效的群组ID");
    }

    const bot = await resolveBotForChat("autoApproveUser", joinRequest.chatId, joinRequest.userId, eventApi);
    try {
      await bot.api.approveChatJoinRequest(Number(joinRequest.chatId), Number(joinRequest.userId));
    } catch (error) {
      // v2.1.1：用户已是群成员（群内验证 bootstrap 已批准过/在 TG 客户端已被其它管理员
      // 批准/重复点击）= 用户确实已在群内，审批目的已达成 —— 按成功继续落库，
      // 绝不当作失败（旧实现直接报错，导致「输入验证码后不真实进群」与
      // 管理端「通过申请 USER_ALREADY_PARTICIPANT」两类线上故障）
      if (isTelegramRequestAlreadyHandled(error) === "already_participant") {
        console.log(
          `User ${joinRequest.userId} already participant of chat ${joinRequest.chatId} — treat approval as done`,
        );
      } else if (error instanceof GrammyError && error.error_code === 400) {
        const reason = describeTelegramError(error);
        console.warn(
          `Telegram rejected approval of user ${joinRequest.userId} for chat ${joinRequest.chatId}: ${error.description}`,
        );
        return new ApprovalResult(false, reason ?? `Telegram API错误：${error.description}`);
      } else {
        throw error;
      }
    }

    const updated = await approveJoinRequest(verificationToken);
    if (!updated) {
      console.error(`Failed to update database for token: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(false, "数据库更新失败");
    }

    console.log(
      `Successfully auto-approved user ${joinRequest.userId} for chat ${joinRequest.chatId}`,
    );

    if (joinRequest.requestType === "telegram") {
      // chat_join_request 的 user_chat_id 是首次私聊可达的会话地址；
      // 验证输入所在的 ctx.chat.id 优先于 from.id，避免用户未 /start 时欢迎消息/跳转按钮 403。
      await sendWelcomeMessage(
        bot,
        joinRequest.chatId,
        joinRequest.userId,
        notificationChatId ?? Number(joinRequest.userId),
        t,
      );
    }

    return new ApprovalResult(true);
  } catch (error) {
    console.error("Unexpected error during auto-approval:", error);
    return new ApprovalResult(false, `自动审批失败：${String(error)}`);
  }
}

/**
 * 直连入群验证通过（v1.1.3）：用户已经物理在群内（普通链接/被拉入），
 * 无需也无法调用 approveChatJoinRequest，仅落库标记通过 + 私聊祝贺。
 */
export async function completeDirectJoinVerification(
  verificationToken: string,
  eventApi?: Api,
  /** v4.0.9 i18n：按用户语言解析欢迎文案 */
  t?: BotTextResolver,
): Promise<ApprovalResult> {
  try {
    const joinRequest = await getJoinRequestByToken(verificationToken);
    if (!joinRequest) {
      console.error(`Direct join request not found for token: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(false, "加群申请不存在");
    }
    if (joinRequest.status !== "pending") {
      console.warn(`Direct join request already processed: ${joinRequest.status}`);
      return new ApprovalResult(false, `申请已处理：${joinRequest.status}`);
    }

    // 私聊欢迎语须由该群绑定的受理 bot 发送；解析失败（主 bot 亦无 token）直接抛错，
    // 不做任何数据库写入（fail-fast，避免「库已批准但返回失败」的半完成状态）
    const bot =
      joinRequest.chatId !== 0n
        ? await resolveBotForChat("directJoinWelcome", joinRequest.chatId, joinRequest.userId, eventApi)
        : null;

    const updated = await approveJoinRequest(verificationToken);
    if (!updated) {
      console.error(`Failed to update database for token: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(false, "数据库更新失败");
    }

    console.log(
      `Direct join verification completed: user ${joinRequest.userId} for chat ${joinRequest.chatId}`,
    );

    if (bot) {
      await sendWelcomeMessage(bot, joinRequest.chatId, joinRequest.userId, undefined, t);
    }

    return new ApprovalResult(true);
  } catch (error) {
    console.error("Unexpected error during direct-join completion:", error);
    return new ApprovalResult(false, `直连入群确认失败：${String(error)}`);
  }
}

/**
 * ======================= 群内验证模式（v2.0.5） =======================
 *
 * 验证渠道 = "group"（默认）时，验证全部在群内完成，输入内容其他成员不可见：
 * - 入群申请链接用户：bootstrap 阶段先批准入群申请（本函数组）→ 用户进群 → 禁言 →
 *   群内验证消息（captcha/code_api = 网页按钮输码；code_self = 4 选 1 按钮）；
 * - 验证通过：completeGroupVerification —— 解禁 + 删除群内验证消息 + 群内欢迎；
 * - 失败/超时：踢出（ban+unban）+ 删除群内验证消息 + 群内超时提示。
 *
 * 群内绝不出现「回复本消息输码」类明文输入通道（code-input.ts 已硬性拦截群内输码），
 * 用户输入只发生在网页（/verify）或 callback 按钮里，其他成员全程不可见。
 */

/** 机器人标准成员发言权限集合（解除禁言时恢复，不越权提升管理员敏感权限） */
const MEMBER_SEND_PERMISSIONS = {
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
} as const;

/** 禁言权限集合（验证通过前全部关闭） */
const MUTED_PERMISSIONS = {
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
} as const;

/**
 * 批准 Telegram 侧加群申请（仅 API 动作，不落库）。
 * 群内验证模式 bootstrap 专用：入群申请先批准让用户进群，验证随后在群内完成，
 * join_requests.status 保持 pending 直到验证通过（超时清理依赖该语义）。
 */
export async function approveTelegramJoinRequest(
  chatId: bigint,
  userId: bigint,
  eventApi?: Api,
): Promise<ApprovalResult> {
  try {
    const bot = await resolveBotForChat("approveTelegramJoinRequest", chatId, userId, eventApi);
    await bot.api.approveChatJoinRequest(Number(chatId), Number(userId));
    console.log(`Approved Telegram join request: user ${userId} for chat ${chatId}`);
    return new ApprovalResult(true);
  } catch (error) {
    // v2.1.1：用户已是群成员 = 本次 bootstrap 的「批准入群」目的已达成（群内验证继续），
    // 绝不当作失败 —— 旧实现把该幂等场景当失败后静默回落私聊验证，用户端表现是
    // 「申请加群后机器人完全没反应」
    if (isTelegramRequestAlreadyHandled(error) === "already_participant") {
      console.log(
        `Join request approval skipped (already participant): user ${userId} for chat ${chatId}`,
      );
      return new ApprovalResult(true);
    }
    if (error instanceof GrammyError && error.error_code === 400) {
      const reason = describeTelegramError(error);
      console.warn(
        `Telegram rejected join request approval of user ${userId} for chat ${chatId}: ${error.description}`,
      );
      return new ApprovalResult(false, reason ?? `Telegram API错误：${error.description}`);
    }
    const reason = describeTelegramError(error) ?? "Telegram API错误";
    console.warn(`Failed to approve join request for user ${userId} (chat ${chatId}): ${reason}`);
    return new ApprovalResult(false, reason);
  }
}

/**
 * 禁言未验证成员（群内验证 bootstrap）：全部发言权限关闭，验证通过时解除。
 * untilDate 兜底上限：即使验证成功路径全部失效，禁言也会到期自动解除（不永久禁言）。
 * 机器人无「限制成员」权限时返回 false（不阻塞验证流程，超时/失败仍会尝试踢出）。
 */
export async function muteUnverifiedMember(
  chatId: bigint,
  userId: bigint,
  untilDate: Date,
  eventApi?: Api,
): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("muteUnverifiedMember", chatId, userId, eventApi);
    // until_date 硬上限 366 天（Telegram 约束），下限 30 秒（Telegram 约束最短 30s）
    const untilSeconds = Math.min(
      Math.max(Math.floor(untilDate.getTime() / 1000), Math.floor(Date.now() / 1000) + 30),
      Math.floor(Date.now() / 1000) + 366 * 24 * 60 * 60,
    );
    await bot.api.restrictChatMember(
      Number(chatId),
      Number(userId),
      { ...MUTED_PERMISSIONS },
      { until_date: untilSeconds },
    );
    console.log(`Muted unverified member: user ${userId} in chat ${chatId}`);
    return true;
  } catch (error) {
    const reason = describeTelegramError(error) ?? "Telegram API错误";
    console.warn(`Failed to mute unverified user ${userId} (chat ${chatId}): ${reason}`);
    return false;
  }
}

/** 解除禁言（验证通过）：恢复标准成员发言权限；未禁言/无权限时静默成功 */
export async function unmuteGroupMember(chatId: bigint, userId: bigint, eventApi?: Api): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("unmuteGroupMember", chatId, userId, eventApi);
    await bot.api.restrictChatMember(Number(chatId), Number(userId), { ...MEMBER_SEND_PERMISSIONS });
    console.log(`Unmuted member after verification: user ${userId} in chat ${chatId}`);
    return true;
  } catch (error) {
    const reason = describeTelegramError(error) ?? "Telegram API错误";
    console.warn(`Failed to unmute user ${userId} (chat ${chatId}): ${reason}`);
    return false;
  }
}

/** 删除指定会话的群内验证提示消息（验证通过/失败/超时后清理群内痕迹） */
export async function deleteSessionPromptMessage(token: string, eventApi?: Api): Promise<boolean> {
  try {
    const session = await getVerificationSession(token);
    if (!session || !session.promptMessageId || session.chatId === 0n) {
      return false;
    }
    const bot = await resolveBotForChat("deleteSessionPromptMessage", session.chatId, session.userId, eventApi);
    await bot.api.deleteMessage(Number(session.chatId), session.promptMessageId);
    return true;
  } catch (error) {
    console.warn(`Failed to delete group verification prompt for token ${token.slice(0, 8)}...:`, error);
    return false;
  }
}

/** 群内 HTML 通知（best effort，发送失败仅记录，绝不影响主流程） */
async function sendGroupNoticeHTML(bot: Bot, chatId: bigint, html: string): Promise<boolean> {
  try {
    await bot.api.sendMessage(Number(chatId), html, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    return true;
  } catch (error) {
    console.warn(`Failed to send group notice to chat ${chatId}:`, error);
    return false;
  }
}

/** 群内验证通过欢迎（mention + 群组可配置成功文案） */
export async function sendGroupWelcome(
  chatId: bigint,
  userId: bigint,
  username: string | null,
  firstName: string,
  lastName: string | null,
  successText: string,
  eventApi?: Api,
): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("sendGroupWelcome", chatId, userId, eventApi);
    // v3.0.3：成功文案支持变量插值（{{bot_name}}/{{bot_username}}/{{chat_title}}）
    const { vars } = await loadApprovalTextContext(chatId);
    const rendered = renderBotTextVars(successText, vars);
    if (!rendered.trim()) return false;
    const mention = userMentionHTML({
      id: Number(userId),
      username,
      first_name: firstName,
      last_name: lastName,
    });
    return await sendGroupNoticeHTML(
      bot,
      chatId,
      `${mention} ${htmlEscape(rendered)}`,
    );
  } catch (error) {
    console.warn(`Failed to send group welcome to user ${userId} (chat ${chatId}):`, error);
    return false;
  }
}

/**
 * 群内验证超时提示（踢出前发送，被禁言成员仍可见群消息）。
 * v2.0.7 直连入群踢出开关（默认关闭）：kicked=false 时不发「已被移出群组」，
 * 改为「本次验证已失效，成员资格保留」——文案与实际动作严格一致。
 */
export async function sendGroupTimeoutNotice(
  chatId: bigint,
  userId: bigint,
  options?: { kicked?: boolean; t?: BotTextResolver },
  eventApi?: Api,
): Promise<boolean> {
  try {
    const bot = await resolveBotForChat("sendGroupTimeoutNotice", chatId, userId, eventApi);
    const t = options?.t ?? (await loadApprovalTextContext(chatId)).resolver();
    const mention = userMentionHTML({ id: Number(userId), first_name: t("join_member_fallback_name") });
    const text = t(options?.kicked === false ? "join_group_timeout_stay" : "join_group_timeout_kicked", { mention });
    if (!text.trim()) return false;
    return await sendGroupNoticeHTML(bot, chatId, text);
  } catch (error) {
    console.warn(`Failed to send group timeout notice (chat ${chatId}):`, error);
    return false;
  }
}

/**
 * 群内验证通过统一完成入口（v2.0.5）：
 * 1. join_requests 落库批准（pending → approved；已批准幂等跳过）；
 * 2. 解除禁言；
 * 3. 删除群内验证提示消息；
 * 4. 群内发送欢迎消息（mention + 可配置成功文案）。
 *
 * 适用于：入群申请链接用户（bootstrap 已在 Telegram 侧批准，无需再调
 * approveChatJoinRequest）与直连入群用户（无需审批动作）。
 *
 * v2.1.1：eventApi（事件接收 bot）优先 —— 解禁/删提示/欢迎全部由收到本次
 * 验证事件的机器人执行，不再依赖绑定行与主 bot token（完整原因见 resolveBotForChat）。
 */
export async function completeGroupVerification(
  verificationToken: string,
  eventApi?: Api,
  /** v4.0.9 i18n：按用户语言解析默认成功文案；未传时按默认语言（中文） */
  t?: BotTextResolver,
): Promise<ApprovalResult> {
  try {
    const joinRequest = await getJoinRequestByToken(verificationToken);
    if (!joinRequest) {
      console.error(`Join request not found for group completion: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(false, "加群申请不存在");
    }
    if (joinRequest.status === "rejected" || joinRequest.status === "expired") {
      console.warn(`Join request already terminal for group completion: ${joinRequest.status}`);
      return new ApprovalResult(false, `申请已处理：${joinRequest.status}`);
    }

    if (joinRequest.status === "pending") {
      const updated = await approveJoinRequest(verificationToken);
      if (!updated) {
        console.error(`Failed to update database for token: ${verificationToken.slice(0, 8)}...`);
        return new ApprovalResult(false, "数据库更新失败");
      }
    }

    if (joinRequest.chatId === 0n) {
      console.log(`Group verification completed for API request: ${verificationToken.slice(0, 8)}...`);
      return new ApprovalResult(true);
    }

    // v3.0.4 解禁兜底：bot 解析失败（绑定缺失 + 主 bot token 缺失）时旧实现直接抛出
    // —— 落库已批准但解禁/删提示/欢迎全部跳过，用户表现为「验证通过后还要等禁言
    // 到期（好几分钟）才解锁」。现在解析失败降级尝试主 bot，仍失败才中断后续步骤。
    let bot: Bot;
    try {
      bot = await resolveBotForChat(
        "completeGroupVerification",
        joinRequest.chatId,
        joinRequest.userId,
        eventApi,
      );
    } catch (resolveError) {
      console.warn(
        `completeGroupVerification: bot resolution failed (chat ${joinRequest.chatId}) — falling back to main bot: ` +
          `${resolveError instanceof Error ? resolveError.message : resolveError}`,
      );
      bot = getBot({
        scenario: "completeGroupVerification-fallback",
        chatId: joinRequest.chatId,
        userId: joinRequest.userId,
      });
    }

    // Telegram 侧入群兜底：极少数场景（bootstrap 审批失败回落私聊验证的群渠道会话）
    // 用户尚未真正进群 —— 验证通过后在此补一次 approveChatJoinRequest
    if (joinRequest.requestType === "telegram") {
      try {
        const member = await bot.api.getChatMember(
          Number(joinRequest.chatId),
          Number(joinRequest.userId),
        );
        if (member.status === "left" || member.status === "kicked") {
          await bot.api.approveChatJoinRequest(
            Number(joinRequest.chatId),
            Number(joinRequest.userId),
          );
          console.log(
            `Late Telegram-side approval in group completion: user ${joinRequest.userId} chat ${joinRequest.chatId}`,
          );
        }
      } catch (membershipError) {
        console.warn(
          `Group completion: could not ensure Telegram-side membership for user ${joinRequest.userId} (chat ${joinRequest.chatId}):`,
          membershipError,
        );
      }
    }

    // 解禁 + 删除群内验证消息（均 best effort，失败不影响验证通过结论）
    await unmuteGroupMember(joinRequest.chatId, joinRequest.userId, eventApi);
    const session = await getVerificationSession(verificationToken);
    if (session?.promptMessageId) {
      const deleted = await bot.api
        .deleteMessage(Number(joinRequest.chatId), session.promptMessageId)
        .then(() => true)
        .catch((error: unknown) => {
          console.warn(
            `Failed to delete verification prompt ${session.promptMessageId} in chat ${joinRequest.chatId}:`,
            error,
          );
          return false;
        });
      if (deleted) {
        console.log(
          `Group verification prompt deleted: chat ${joinRequest.chatId} message ${session.promptMessageId}`,
        );
      }
    }

    // 群内欢迎（mention + 可配置成功文案）；v3.0.2：文案显式置空 = 不发送
    const settings = await getGroupSettings(joinRequest.chatId);
    const welcomeText = settings?.successText ?? (t ?? (await loadApprovalTextContext(joinRequest.chatId)).resolver())("code_success_default");
    if (welcomeText.trim()) {
      await sendGroupWelcome(
        joinRequest.chatId,
        joinRequest.userId,
        joinRequest.username,
        joinRequest.firstName,
        joinRequest.lastName,
        welcomeText,
        eventApi,
      );
    }

    console.log(
      `Group verification completed: user ${joinRequest.userId} for chat ${joinRequest.chatId}`,
    );
    return new ApprovalResult(true);
  } catch (error) {
    console.error("Unexpected error during group completion:", error);
    return new ApprovalResult(false, `群内验证完成失败：${String(error)}`);
  }
}

/** settleCompletedVerification 的结果：ok=false 时 error 携带原因（仅日志与自愈判断用） */
export interface SettleResult {
  ok: boolean;
  error: string | null;
}

/**
 * v3.0.4 验证完成后的统一「结算」入口：
 * 会话 captcha_completed=1 后，把对应的加群申请推进到最终状态。渠道判定与
 * POST /api/v1/verify 的完成分支保持同源语义（resolveJoinVerifyChannel + "direct"）：
 * - 群内验证渠道 → completeGroupVerification（落库批准 + 解禁 + 删群内提示 + 群内欢迎）；
 * - 其余（私聊验证/直连入群）→ autoApproveUser（Telegram 侧批准 + 落库 + 私聊欢迎）；
 * - API 请求（无群）→ 仅落库批准。
 *
 * 两个调用方：
 * 1. POST /api/v1/verify（验证提交后的首次结算，容错语义不变）；
 * 2. GET /api/v1/verification-status/[token]（验证页轮询自愈：首次结算曾因
 *    Telegram 瞬时故障/无事件 bot 上下文失败时，重新推进，消除「一直卡在等待处理」）。
 * 幂等：申请已 approved 时 completeGroupVerification/autoApproveUser 均按已处理安全返回。
 */
export async function settleCompletedVerification(token: string): Promise<SettleResult> {
  try {
    const session = await getVerificationSession(token);
    if (!session) {
      return { ok: false, error: "验证会话不存在" };
    }
    const joinRequest = await getJoinRequestByToken(token);
    const isApiRequest =
      session.chatId === 0n || (joinRequest !== null && joinRequest.requestType === "api");

    // 与 POST /api/v1/verify 一致：API 请求（无真实群组）仅落库批准
    if (isApiRequest && (joinRequest === null || joinRequest.chatId === 0n)) {
      if (joinRequest !== null && joinRequest.status !== "approved") {
        const ok = await approveJoinRequest(token);
        return { ok, error: ok ? null : "数据库更新失败" };
      }
      return { ok: true, error: null };
    }

    const groupSettings = session.chatId !== 0n ? await getGroupSettings(session.chatId) : null;
    const groupChannel =
      groupSettings !== null &&
      resolveJoinVerifyChannel(groupSettings, session.chatId, "direct") === "group";

    if (groupChannel) {
      const completion = await completeGroupVerification(token);
      return {
        ok: completion.success,
        error: completion.success ? null : (completion.error ?? "群内验证完成失败"),
      };
    }

    const approvalResult = await autoApproveUser(token);
    return {
      ok: approvalResult.success,
      error: approvalResult.success ? null : (approvalResult.error ?? "自动审批失败"),
    };
  } catch (error) {
    console.error(`Unexpected error during verification settle (${token.slice(0, 8)}...):`, error);
    return { ok: false, error: `结算异常：${String(error)}` };
  }
}
