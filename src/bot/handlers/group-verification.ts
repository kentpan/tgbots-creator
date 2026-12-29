import { InlineKeyboard, type Api } from "grammy";
import type { BotContext } from "../context";
import { codeQuestion } from "../verification-question";
import {
  getBot,
  getGroupSettings,
  getJoinRequestByToken,
  getPendingSessionForUserChat,
  getVerificationSession,
  isSessionExpired,
  setSessionPromptMessage,
  type GroupSettingsRow,
  type VerificationSessionRow,
} from "@/database/operations";
import { resolveJoinVerifyChannel } from "@/services/join-verify";
import { parseBotMenuConfig, type MenuMessageContent } from "@/services/menu-config";
import { sendMenuMessage } from "@/services/bot-menu";
import { generateJoinCode } from "@/utils/crypto";
import { htmlEscape, userMentionHTML } from "@/utils/html";
import { muteUnverifiedMember } from "@/services/approval";
import { evaluateSubmittedCode } from "@/services/verification-flow";
import type { BotTextResolver } from "@/services/bot-messages";
import { botText } from "./i18n";

/**
 * 群内验证模式（v2.0.5）—— 群内验证消息与点选交互：
 *
 * 三种验证方式的群内形态（前提：输入内容其他成员不可见）：
 * - captcha（人机验证）      → 群内消息 + URL 按钮打开 /verify 网页完成人机验证；
 * - code_api（外部卡密 API） → 群内消息 + URL 按钮打开 /verify 网页输入卡密
 *                              （网页调外部 API 校验，卡密不落入群聊）；
 * - code_self（自动验证码）   → 群内消息 + 4 选 1 数字按钮（callback 提交，
 *                              其他成员仅看到候选码按钮，点击结果只有机器人可见）。
 *
 * 群内默认绝不提供「回复消息明文输码」通道（code-input.ts 已硬性拦截），
 * 所有用户输入都发生在网页或 callback payload 里，群成员全程不可见。
 *
 * v2.1.5 受控例外：群设置开启 reply_code_in_group（群内回复输码快速验证）且
 * 方式为 code_self/code_api 时，群内提示改为 force_reply 形态（送达即自动聚焦
 * 输入框进入回复态），用户回复输码 —— 该模式下不禁言（输码需要发言权限），
 * 验证结束/失败后自动删除验证提示与验证码消息（机器人需具备「删除消息」权限）。
 */

/** code_self 4 选 1 按钮的 callback_data 前缀：vs:{token}:{choice} */
export const CODE_SELF_CALLBACK_PREFIX = "vs:";

/** code_self 候选按钮数量（1 正确 + 3 干扰） */
const CODE_SELF_CHOICES = 4;

/**
 * v2.1.5 群内回复输码模式的判定：群设置开启 reply_code_in_group 且方式为
 * code_self/code_api（captcha 必须在验证网页完成，无回复输码形态）。
 */
export function isGroupReplyInputMode(
  settings: GroupSettingsRow | null,
  method: string,
): boolean {
  return (
    settings?.replyCodeInGroup === true &&
    (method === "code_self" || method === "code_api")
  );
}

export function isCodeSelfCallbackData(data: string): boolean {
  return data.startsWith(CODE_SELF_CALLBACK_PREFIX) && data.split(":").length === 3;
}

interface JoinPromptUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface JoinPromptChat {
  id: number;
  title?: string;
}

/** 按验证方式组装群内提示正文（HTML，提及新成员并说明不可见性；文案按语言取自注册表） */
function buildGroupPromptHTML(
  method: string,
  user: JoinPromptUser,
  chatTitle: string,
  timeoutSeconds: number,
  t: BotTextResolver,
): string {
  const minutes = Math.max(1, Math.round(timeoutSeconds / 60));
  const vars = { mention: userMentionHTML(user), title: htmlEscape(chatTitle), minutes };
  switch (method) {
    case "captcha":
      return t("join_group_prompt_captcha", vars);
    case "code_api":
      return t("join_group_prompt_code_api", vars);
    case "code_self":
      return t("join_group_prompt_code_self", vars);
    default:
      return t("join_group_prompt_default", vars);
  }
}

/** 生成 code_self 候选按钮：1 个正确码（会话落库的 expectedCode）+ 3 个互不相同的干扰码 */
function buildCodeSelfChoices(correct: string): string[] {
  const choices = new Set<string>([correct]);
  let guard = 0;
  while (choices.size < CODE_SELF_CHOICES && guard < 200) {
    guard += 1;
    const decoy = generateJoinCode(correct.length);
    choices.add(decoy);
  }
  // 干扰码生成理论上可能撞车（生成空间 9*10^(n-1) 足够大，200 次兜底后仍不足则补随机数）
  while (choices.size < CODE_SELF_CHOICES) {
    choices.add(String(Date.now() % 1000000).padStart(correct.length, "0"));
  }
  return Array.from(choices).sort(() => Math.random() - 0.5);
}

/**
 * v2.1.5 群内回复输码快速提示（reply_code_in_group=true 且 code_self/code_api）：
 * 与私聊验证同一交互形态 —— force_reply 提示（送达即自动聚焦输入框进入回复态，
 * 用户无需点击任何按钮即可直接输码），提示正文带 stateless-question 隐形后缀，
 * 用户回复该消息时机器人即可收到验证码（Telegram 隐私模式开启的群组同样可用：
 * 「回复机器人消息」始终可达）。
 *
 * code_self：提示内直接展示一次性验证码（用户明确接受输码在群内短暂可见）；
 * code_api：用户输入自己持有的外部卡密（验证码本身不落群聊）。
 * 验证结束/失败/超时后机器人自动删除验证提示与验证码消息（code-input.ts /
 * approval.ts 协同，需机器人具备「删除消息」管理员权限，失败 best effort）。
 */
function buildGroupReplyPromptHTML(
  session: VerificationSessionRow,
  settings: GroupSettingsRow,
  user: JoinPromptUser,
  chatTitle: string,
  timeoutSeconds: number,
  t: BotTextResolver,
): string {
  const minutes = Math.max(1, Math.round(timeoutSeconds / 60));
  const promptText = htmlEscape(settings.promptText ?? t("group_prompt_default"));
  const code = session.method === "code_self" && session.expectedCode ? htmlEscape(session.expectedCode) : "";
  return (
    t("join_group_reply_prompt", {
      mention: userMentionHTML(user),
      title: htmlEscape(chatTitle),
      prompt: promptText,
      code,
      minutes,
    }) + codeQuestion.messageSuffixHTML()
  );
}

export interface GroupPromptOutcome {
  /** 提示消息是否成功发送到群内 */
  sent: boolean;
  /** 群内提示消息 id（成功时回写会话，供验证结束/超时后删除） */
  messageId: number | null;
}

/**
 * v3.0.4 群内验证提示自定义（消息内嵌按钮 → 自动发送）：
 * 管理端在「功能配置 → 消息内嵌按钮」配置的消息内容 + 按钮布局，作为群内验证
 * 提示自动发送（替代默认欢迎文案）。按钮中至少一个「外部验证 API」按钮，
 * 点击回调走 jv: 前缀（handleJoinPromptButton）。
 */
export interface JoinPromptCustomization {
  content: MenuMessageContent;
  keyboard: InlineKeyboard;
}

/**
 * v3.0.4 加群验证提示按钮回调（jv:<botId>:<row>:<col>）：
 * - 防代验：仅存在本群待验证会话的成员可点击（其他成员点击无副作用）；
 * - verify.private_reply 开启 → 验证提示发到点击者私聊，在私聊回复验证码
 *   （复用 codeQuestion（tgcode）→ processCodeAnswer → evaluateSubmittedCode
 *   现有统一管道，按用户维度定位会话，天然只验证本人的任务）；
 * - 关闭 → 群内 force-reply 提示，直接在群里回复验证码。
 * 验证通过/失败/超时全部复用现有管道（解禁/删提示/欢迎/踢出），解禁由
 * 收到本回调的机器人（ctx.api）执行 —— 即时生效，无需等待禁言到期。
 */
export const JOIN_PROMPT_CALLBACK_PREFIX = "jv:";

export function isJoinPromptCallbackData(data: string): boolean {
  return data.startsWith(JOIN_PROMPT_CALLBACK_PREFIX) && data.split(":").length === 4;
}

export async function handleJoinPromptButton(
  ctx: BotContext,
  next?: () => Promise<void>,
): Promise<void> {
  const data = ctx.callbackQuery?.data ?? "";
  if (!isJoinPromptCallbackData(data)) {
    await next?.();
    return;
  }
  const from = ctx.from;
  const chat = ctx.chat;
  if (!from || from.is_bot || !chat) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_data_error") });
    return;
  }
  const [, botIdRaw, rowRaw, colRaw] = data.split(":");
  if (!/^\d+$/.test(botIdRaw) || !/^\d+$/.test(rowRaw) || !/^\d+$/.test(colRaw)) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_data_error") });
    return;
  }

  // 防代验：仅本群存在待验证会话的用户可点击（会话按 user+chat 绑定，天然锁定用户）
  const session = await getPendingSessionForUserChat(BigInt(from.id), BigInt(chat.id));
  if (!session) {
    await ctx.answerCallbackQuery({
      text: botText(ctx, "join_cb_not_your_task"),
      show_alert: true,
    });
    return;
  }
  if (session.method === "captcha") {
    await ctx.answerCallbackQuery({
      text: botText(ctx, "join_cb_captcha_only"),
      show_alert: true,
    });
    return;
  }

  const botRow = await getBot(BigInt(botIdRaw));
  const config = parseBotMenuConfig(botRow?.menuConfig ?? null);
  const button = config.root.rows[Number(rowRaw)]?.buttons[Number(colRaw)];
  const verify = button?.action.type === "verify" ? button.action.verify : undefined;
  if (!verify || !verify.method_id) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_verify_button_misconfigured") });
    return;
  }

  const inputHint = verify.input_hint_text?.trim() || botText(ctx, "join_cb_input_hint_default");
  const promptText = verify.prompt_text?.trim() || botText(ctx, "group_prompt_default");
  const code = session.method === "code_self" && session.expectedCode ? htmlEscape(session.expectedCode) : "";
  const codeLine = code ? `\n\n${botText(ctx, "code_line", { code })}` : "";

  if (verify.private_reply === true) {
    // 使用私聊回复：验证提示发到点击者私聊，用户在私聊对话中回复验证码。
    // 会话按 user id 定位（getPendingCodeContext），其他成员回复各自会话互不影响。
    const dmText =
      `${htmlEscape(inputHint)}\n\n${htmlEscape(promptText)}${codeLine}\n\n` +
      botText(ctx, "join_cb_dm_notice") +
      codeQuestion.messageSuffixHTML();
    try {
      await ctx.api.sendMessage(from.id, dmText, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { force_reply: true, input_field_placeholder: botText(ctx, "join_cb_dm_placeholder") },
      });
      await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_dm_sent") });
      console.log(
        `Join prompt button (private reply): user ${from.id} chat ${chat.id} session=${session.token.slice(0, 8)}...`,
      );
    } catch (error) {
      console.warn(
        `Join prompt private DM failed: user ${from.id} chat ${chat.id} — ${error instanceof Error ? error.message : error}`,
      );
      await ctx.answerCallbackQuery({
        text: botText(ctx, "join_cb_dm_unavailable"),
        show_alert: true,
      });
    }
    return;
  }

  // 群内直接回复验证码：force-reply 提示（回执/清理走 reply-input 既有语义）
  const groupText =
    `${htmlEscape(promptText)}${codeLine}\n\n` +
    botText(ctx, "join_group_reply_hint") +
    codeQuestion.messageSuffixHTML();
  await codeQuestion.replyWithHTML(ctx, groupText);
  await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_group_reply_hint") });
  console.log(
    `Join prompt button (group reply): user ${from.id} chat ${chat.id} session=${session.token.slice(0, 8)}...`,
  );
}

/**
 * 群内验证 bootstrap 的发送阶段：禁言 + 群内验证消息（按方式组装按钮）。
 *
 * v2.1.5 群内回复输码模式（reply_code_in_group=true 且 code_self/code_api）：
 * 用户需在群内回复提示输码 —— 禁言会导致无法发言，该模式**不禁言**，提示改为
 * force_reply 形态（无按钮）；captcha 仍走网页按钮，code_self 默认仍走 4 选 1。
 *
 * 禁言失败（机器人无「限制成员」权限）不阻塞验证：提示照发，超时/失败仍会尝试踢出；
 * 提示发送失败（机器人被移出群/无发言权限）返回 sent=false，由调用方记录日志——
 * 会话仍然存在，超时清理会按既定逻辑处理。
 */
export async function muteAndSendGroupPrompt(
  api: Api,
  chat: JoinPromptChat,
  user: JoinPromptUser,
  session: VerificationSessionRow,
  settings: GroupSettingsRow | null,
  webAppBaseUrl: string,
  verifyButtonText: string,
  /** v4.0.9 i18n：按新成员语言解析文案（调用方按更新上下文创建） */
  t: BotTextResolver,
  custom?: JoinPromptCustomization,
): Promise<GroupPromptOutcome> {
  // v2.1.5 群内回复输码模式：不禁言（禁言成员无法在群内发言/回复输码）
  const replyInputMode = isGroupReplyInputMode(settings, session.method);

  // 1. 禁言（验证通过前无法发言；until_date 已在服务内做 30s~366d 边界钳制）
  // v2.1.1：禁言也由事件接收 bot（api）执行，不再依赖绑定行/主 bot token
  if (!replyInputMode) {
    await muteUnverifiedMember(BigInt(chat.id), BigInt(user.id), session.expiresAt, api);
  } else {
    console.log(
      `Group reply-input mode enabled: user ${user.id} chat ${chat.id} method=${session.method} — skip mute (member must be able to reply)`,
    );
  }

  // v3.0.4 自定义提示（消息内嵌按钮配置）：优先于默认文案/按钮 —— 内容与按钮布局
  // 完全按管理端配置发送（sendMenuMessage 支持 文本/图片/视频/相册），按钮回调
  // jv: 前缀由 handleJoinPromptButton 处理。发送失败回落默认提示（best effort）。
  if (custom) {
    try {
      const sent = await sendMenuMessage(api, chat.id, custom.content, {
        replyMarkup: custom.keyboard,
      });
      await setSessionPromptMessage(session.token, sent.messageId);
      console.log(
        `Custom group verification prompt sent: user ${user.id} chat ${chat.id} method=${session.method} message=${sent.messageId}`,
      );
      return { sent: true, messageId: sent.messageId };
    } catch (error) {
      console.error(
        `Failed to send custom group verification prompt to chat ${chat.id} — falling back to default:`,
        error,
      );
    }
  }

  // 2. 组装键盘/提示形态：回复输码 → force_reply 提示（无按钮）；
  //    code_self 默认 → 4 选 1；captcha/code_api 默认 → URL 按钮打开验证网页
  let replyMarkup: InlineKeyboard | undefined;
  let html: string;
  if (replyInputMode && settings) {
    html = buildGroupReplyPromptHTML(
      session,
      settings,
      user,
      chat.title ?? t("join_default_group_title"),
      Math.max(30, Math.round((session.expiresAt.getTime() - Date.now()) / 1000)),
      t,
    );
  } else if (session.method === "code_self" && session.expectedCode) {
    const choices = buildCodeSelfChoices(session.expectedCode);
    const keyboard = new InlineKeyboard();
    choices.forEach((choice, index) => {
      keyboard.text(t("join_code_choice_button", { code: choice }), `${CODE_SELF_CALLBACK_PREFIX}${session.token}:${choice}`);
      if (index % 2 === 1) keyboard.row();
    });
    replyMarkup = keyboard;
    html = buildGroupPromptHTML(
      session.method,
      user,
      chat.title ?? t("join_default_group_title"),
      Math.max(30, Math.round((session.expiresAt.getTime() - Date.now()) / 1000)),
      t,
    );
  } else {
    const verifyUrl = `${webAppBaseUrl.replace(/\/$/, "")}/verify?token=${session.token}`;
    replyMarkup = new InlineKeyboard().url(verifyButtonText || t("join_verify_button_default"), verifyUrl);
    html = buildGroupPromptHTML(
      session.method,
      user,
      chat.title ?? t("join_default_group_title"),
      Math.max(30, Math.round((session.expiresAt.getTime() - Date.now()) / 1000)),
      t,
    );
  }

  try {
    const message = await api.sendMessage(chat.id, html, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    await setSessionPromptMessage(session.token, message.message_id);
    console.log(
      `Group verification prompt sent: user ${user.id} chat ${chat.id} method=${session.method} message=${message.message_id}${replyInputMode ? " (reply-input mode)" : ""}`,
    );
    return { sent: true, messageId: message.message_id };
  } catch (error) {
    console.error(`Failed to send group verification prompt to chat ${chat.id}:`, error);
    return { sent: false, messageId: null };
  }
}

/**
 * code_self 4 选 1 点选回调处理器（callback_query:data）。
 *
 * 注册在菜单插件之后：非本模块的 callback（菜单/其他）原样放行 next()，
 * 仅消费 vs: 前缀数据。校验链：会话有效 → 点击者必须是会话本人（防代点）→
 * 统一校验管道 evaluateSubmittedCode（尝试次数/失效/群内踢出/解禁/欢迎全复用）。
 */
export async function handleVerificationChoice(
  ctx: BotContext,
  next?: () => Promise<void>,
): Promise<void> {
  const data = ctx.callbackQuery?.data ?? "";
  if (!isCodeSelfCallbackData(data)) {
    await next?.();
    return;
  }

  const [, token, choice] = data.split(":");
  const from = ctx.from;
  if (!from || from.is_bot || !token || !choice) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_data_error") });
    return;
  }

  const session = await getVerificationSession(token);
  if (
    !session ||
    session.method !== "code_self" ||
    session.captchaCompleted ||
    isSessionExpired(session)
  ) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_expired") });
    return;
  }

  // 防代点：只有会话本人点按有效（其他成员点击不消耗次数、不产生任何副作用）
  if (Number(session.userId) !== from.id) {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_not_your_choice") });
    return;
  }

  const joinRequest = await getJoinRequestByToken(token);
  if (!joinRequest || joinRequest.status !== "pending") {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_expired") });
    return;
  }

  const settings = await getGroupSettings(session.chatId);
  // v2.0.12 三态：auto 按群 chat_id 判定（同一群判定结果恒定，与 bootstrap 一致）；
  // 显式配置被切换时旧会话失效要求重新申请
  // v3.0.3：改用与 bootstrap/验证网页同一实现（显式申请处理方式 group/dm 优先）
  if (resolveJoinVerifyChannel(settings, session.chatId, "direct") !== "group") {
    await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_channel_changed") });
    return;
  }

  // 统一校验管道：正确 → completeGroupVerification（落库批准 + 解禁 + 删提示 + 群内欢迎）；
  // 错误 → 计次 / 次数用尽 → 失效 + 踢出 + 删提示（verification-flow 群内分支）
  const result = await evaluateSubmittedCode({
    userId: BigInt(from.id),
    username: from.username ?? null,
    code: choice,
    preloaded: { session, joinRequest, settings },
    t: ctx.t,
    texts: ctx.botTexts,
    textVars: {
      botName: ctx.me?.first_name ?? null,
      botUsername: ctx.me?.username ?? null,
      chatTitle: ctx.chat?.title ?? null,
    },
  });

  switch (result.outcome) {
    case "success":
      await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_success") });
      break;
    case "failed_retry":
      await ctx.answerCallbackQuery({
        text: botText(ctx, "join_cb_wrong_code", { remaining: result.remaining ?? 0 }),
        show_alert: true,
      });
      break;
    case "failed_expired":
      // v2.0.7：直连用户踢出开关关闭时保留在群内 —— 文案与实际动作一致
      await ctx.answerCallbackQuery({
        text: botText(ctx, result.stayedInGroup ? "join_cb_exhausted_stay" : "join_cb_exhausted_kicked"),
        show_alert: true,
      });
      break;
    case "network_error":
      await ctx.answerCallbackQuery({ text: botText(ctx, "join_cb_network_error") });
      break;
    default:
      await ctx.answerCallbackQuery({
        text: result.replyText || botText(ctx, "join_cb_state_error"),
      });
  }
  console.log(
    `Code self choice processed: user ${from.id} chat ${session.chatId} outcome=${result.outcome}`,
  );
}

// v2.0.7 说明：原 cleanupGroupVerificationFailure（无条件踢出版善后函数）已删除 ——
// 失效善后统一走 verification-flow.ts evaluateSubmittedCode 的失败分支
// （按 group_settings.kick_direct_joins 开关决策踢出/保留，避免旁路绕过开关）。
