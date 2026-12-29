import { Bot, Context, Keyboard } from "grammy";
import type { Message } from "grammy/types";
import { getTgApiBotUser } from "@/database/operations";
import type { BotContext } from "../context";
import {
  appendFeedbackReply,
  createFeedbackTicket,
  getFeedbackTicket,
  listFeedbackReplies,
  listFeedbackTicketsByUser,
  setFeedbackTicketStatus,
  FEEDBACK_TICKET_STATUS,
  type FeedbackTicketRow,
} from "@/database/feedback-operations";
import { htmlEscape } from "@/utils/html";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";
import { renderMenuTemplate, varsFromContext } from "@/services/menu-config";
import {
  SUPPORT_TEXT_DEFAULTS,
  supportTextsFromFlat,
  supportTextsFromResolver,
  type SupportTexts,
} from "@/services/support-texts";
import {
  parseBotTexts,
  parseBotTextsI18n,
  resolveBotText,
  type BotTextSource,
} from "@/services/bot-messages";
import { normalizeTgApiSection, resolveTgApiTexts } from "@/services/tgapi-config";

/**
 * 客服支持 / 用户反馈（v4.0.8）—— 所有机器人通用的工单交互（图示交互逐字实现）：
 *
 *   入口（内嵌按钮 / 自定义键盘按钮 / 指令 /support：交互类型 support 或 TGAPI 指令 /support）
 *     → 机器人发送「客服支持」消息（标题 + 正文），底部附「➕ 提交工单」「🗂 我的工单」内嵌按钮
 *   点击「提交工单」→ 机器人发送提交提示，键盘只保留「❌ 取消」
 *     → 用户发送一条消息（文字/图片/视频/文件/语音）= 提交工单，机器人回复工单编号并恢复原键盘
 *     → 点击「取消」= 取消提交
 *   点击「我的工单」→ 列出该用户在本机器人提交过的工单（编号/状态/时间/摘要）
 *     → 点击某张工单 → 工单详情（原始消息 + 全部往来）+「补充说明」「关闭工单」「返回」按钮
 *     → 「补充说明」= 再发送一条消息追加到工单；「关闭工单」= 用户主动关闭
 *   客服在管理后台「机器人 → 用户反馈」回复 → 机器人把回复发送到用户私聊（附「查看工单」按钮）
 *
 * 实现要点：
 * - 工单消息上的内嵌按钮使用原生 callback_data（spt: 前缀），由本模块的 callback 处理器路由，
 *   不经 @grammyjs/menu（菜单插件按菜单 id 路由，无法承载按用户动态生成的工单按钮）；
 * - 「等待用户发送工单内容」的状态保存在会话（ctx.session.support）：处理器在 createMenuBot
 *   中注册于全部能力处理器之前，保证用户下一条消息优先被工单流程消费（TGAPI 自定义键盘
 *   对话流程会消费全部私聊消息，顺序尤为关键）；
 * - 全部文案经 SupportTexts 解析（普通机器人 = bots.config.texts；TGAPI = 按语言的双语文案），
 *   默认值即图示文案。
 */

/** 工单内嵌按钮 callback_data 前缀 */
export const SUPPORT_CALLBACK_PREFIX = "spt:";

/** 客服支持入口指令名（指令库自定义指令 /support，点击按钮与手输指令同源） */
export const SUPPORT_COMMAND_NAME = "support";

/** 工单列表一次展示的最多条数 */
const TICKET_LIST_LIMIT = 10;

export interface SupportRuntimeDeps {
  botId: bigint;
  /** 按当前上下文解析客服支持文案（普通机器人 / TGAPI 双语由宿主决定） */
  resolveTexts: (ctx: Context) => SupportTexts;
  /** 提交/补充提示阶段结束后恢复的 reply_markup（有自定义键盘 = 按用户语言渲染的主键盘；无 = 移除键盘） */
  restoreMarkup: (ctx: Context) => Keyboard | { remove_keyboard: true };
  /** 机器人 @用户名（群内点击时生成打开私聊按钮；未知时为 null） */
  botUsername: string | null;
  /** v4.0.9 是否 TGAPI 申请机器人：仅此类机器人有 TGAPI 申请记录可查手机号（避免每次提交工单多一次数据库读取） */
  tgapiEnabled?: boolean;
  /** v4.0.9 接收工单的机器人名称（提交时记录到工单） */
  botName: string;
}

/** 工单状态名称（文案配置 status*；v4.0.9 可配置） */
function statusLabel(texts: SupportTexts, status: FeedbackTicketRow["status"]): string {
  return status === "replied" ? texts.statusReplied : status === "closed" ? texts.statusClosed : texts.statusOpen;
}

/** 工单内容类型名称（文案配置 contentType*；未登记的类型原样显示类型名） */
function contentLabel(texts: SupportTexts, contentType: string): string {
  const labels: Record<string, string> = {
    text: texts.contentTypeText,
    photo: texts.contentTypePhoto,
    video: texts.contentTypeVideo,
    video_note: texts.contentTypeVideoNote,
    animation: texts.contentTypeAnimation,
    audio: texts.contentTypeAudio,
    voice: texts.contentTypeVoice,
    document: texts.contentTypeDocument,
    sticker: texts.contentTypeSticker,
  };
  return labels[contentType] ?? contentType;
}

/**
 * 按机器人配置解析客服支持文案：
 * - TGAPI 申请机器人（tgapi.enabled）：按用户语言取「消息配置」双语覆盖（缺失回落内置默认）；
 * - 普通机器人：bots.config.texts（support_* 键，缺失回落内置默认）。
 */
export function resolveSupportTextsForBot(
  profile: { texts?: unknown; textsI18n?: unknown; tgapi?: unknown },
  locale: string,
): SupportTexts {
  const tgapi = normalizeTgApiSection(profile.tgapi);
  if (tgapi.enabled) {
    return supportTextsFromFlat(resolveTgApiTexts(tgapi, locale), locale);
  }
  const source: BotTextSource = {
    texts: parseBotTexts(profile.texts),
    textsI18n: parseBotTextsI18n(profile.textsI18n),
  };
  // supportTextsFromResolver 传入的已是注册表键名（support_<字段名>），直接按该键解析
  return supportTextsFromResolver((registryKey) => resolveBotText(source, registryKey, locale));
}

/** 用户消息 → 工单内容（支持文字/图片/视频/视频消息/动图/音频/语音/文件/贴纸；不支持 = null） */
export function extractSupportContent(
  msg: Message | undefined,
): { contentType: string; text: string | null; fileId: string | null } | null {
  if (!msg) return null;
  if (msg.text !== undefined) return { contentType: "text", text: msg.text, fileId: null };
  if (msg.photo?.length) {
    return { contentType: "photo", text: msg.caption ?? null, fileId: msg.photo[msg.photo.length - 1].file_id };
  }
  if (msg.video) return { contentType: "video", text: msg.caption ?? null, fileId: msg.video.file_id };
  if (msg.video_note) return { contentType: "video_note", text: null, fileId: msg.video_note.file_id };
  if (msg.animation) return { contentType: "animation", text: msg.caption ?? null, fileId: msg.animation.file_id };
  if (msg.audio) return { contentType: "audio", text: msg.caption ?? null, fileId: msg.audio.file_id };
  if (msg.voice) return { contentType: "voice", text: msg.caption ?? null, fileId: msg.voice.file_id };
  if (msg.document) return { contentType: "document", text: msg.caption ?? null, fileId: msg.document.file_id };
  if (msg.sticker) return { contentType: "sticker", text: null, fileId: msg.sticker.file_id };
  return null;
}

function snippet(text: string | null, maxLength = 60): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength)}…` : flat;
}

function render(text: string, ctx: Context, extra: Record<string, unknown> = {}): string {
  return renderMenuTemplate(text, { ...varsFromContext(ctx), ...extra });
}

/** 工单时间展示（北京时间，与操作日志等管理端展示同一工具） */
function formatTicketTime(date: Date): string {
  return formatBeijingDateTimeMinute(date);
}

/** 提交/补充阶段的「取消」键盘（ReplyKeyboard，仅一个取消按钮，danger 红色样式） */
function cancelKeyboard(cancelLabel: string): Keyboard {
  return new Keyboard().text(cancelLabel).style("danger").resized().oneTime();
}

/** 内嵌按钮回调中被点击按钮的名称（非按钮回调 = 空串）；作为客服支持消息标题（跟随按钮名称） */
export function clickedButtonText(ctx: Context): string {
  const data = ctx.callbackQuery?.data;
  if (data === undefined) return "";
  const keyboard = ctx.callbackQuery?.message?.reply_markup?.inline_keyboard ?? [];
  for (const row of keyboard) {
    for (const button of row) {
      if ("callback_data" in button && button.callback_data === data) return button.text;
    }
  }
  return "";
}

/** 用户手机号（能获取到时）：TGAPI 申请机器人已为该用户申请过 APP 的号码，或用户在私聊中向机器人共享过的号码 */
async function lookupUserPhone(ctx: BotContext, deps: SupportRuntimeDeps): Promise<string | null> {
  if (deps.tgapiEnabled && ctx.from) {
    const tgapiUser = await getTgApiBotUser(deps.botId, BigInt(ctx.from.id));
    if (tgapiUser?.appPhone) return tgapiUser.appPhone;
  }
  return ctx.session?.supportPhone ?? null;
}

/** 把用户在私聊中发出的一条消息落为工单（提交阶段共用）：记录接收机器人名称、用户名与手机号（可获取到时） */
async function submitTicketFromMessage(ctx: BotContext, deps: SupportRuntimeDeps): Promise<boolean> {
  const from = ctx.from;
  const chat = ctx.chat;
  if (!from || !chat || chat.type !== "private") return false;
  const content = extractSupportContent(ctx.msg);
  if (!content) return false;
  const ticketId = await createFeedbackTicket({
    botId: deps.botId,
    userId: BigInt(from.id),
    chatId: BigInt(chat.id),
    username: from.username ?? null,
    firstName: from.first_name ?? null,
    botName: deps.botName,
    phone: await lookupUserPhone(ctx, deps),
    contentType: content.contentType,
    text: content.text,
    fileId: content.fileId,
    messageId: ctx.msg?.message_id ?? null,
  });
  console.log(
    `[support] bot #${String(deps.botId)} ticket #${String(ticketId)} created by user ${from.id} (${content.contentType})`,
  );
  const confirmed = render(deps.resolveTexts(ctx).submittedText, ctx, { id: String(ticketId) });
  await finishInputStage(ctx, deps, confirmed);
  return true;
}

/** 发送客服支持消息（入口）：标题 + 正文 + 「提交工单」「我的工单」内嵌按钮；overrides 可覆盖文案（如按钮级欢迎正文） */
export async function openSupportMenu(
  ctx: BotContext,
  title: string,
  overrides: Partial<SupportTexts> = {},
): Promise<void> {
  const deps = ctx.botSupport;
  if (!deps) {
    if (SUPPORT_TEXT_DEFAULTS.unavailableText.trim()) {
      await ctx.reply(SUPPORT_TEXT_DEFAULTS.unavailableText);
    }
    console.error(`[support] openSupportMenu called without runtime deps (bot ${String(ctx.botId)})`);
    return;
  }
  if (ctx.chat?.type !== "private") {
    // 工单的提交与查看仅限私聊：群组/频道内引导用户打开与机器人的私聊
    const username = deps.botUsername;
    const groupTexts = deps.resolveTexts(ctx);
    const guide = render(groupTexts.privateOnlyText, ctx);
    if (!guide.trim()) return;
    const openChatLabel = groupTexts.openChatLabel.trim();
    await ctx.reply(guide, {
      ...(username && openChatLabel
        ? { reply_markup: { inline_keyboard: [[{ text: openChatLabel, url: `https://t.me/${username}` }]] } }
        : {}),
    });
    return;
  }
  const texts = { ...deps.resolveTexts(ctx), ...overrides };
  // 标题：按钮触发时跟随按钮名称（客服支持 / 用户反馈…）；指令触发（title 为空）时用文案配置的标题
  const heading = title.trim() || texts.title.trim();
  const body = render(texts.welcome, ctx);
  const message = [heading ? `<b>${htmlEscape(heading)}</b>` : "", htmlEscape(body)]
    .filter((part) => part.length > 0)
    .join("\n\n");
  await ctx.reply(message || "​", {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: texts.submitLabel, callback_data: `${SUPPORT_CALLBACK_PREFIX}new` }],
        [{ text: texts.ticketsLabel, callback_data: `${SUPPORT_CALLBACK_PREFIX}list` }],
      ],
    },
  });
}

async function startTicketInput(ctx: BotContext, deps: SupportRuntimeDeps, stage: "ticket" | "append", ticketId?: number): Promise<void> {
  const texts = deps.resolveTexts(ctx);
  if (stage === "append") {
    const ticket = ticketId ? await getFeedbackTicket(BigInt(ticketId)) : null;
    if (!ticket || ticket.botId !== deps.botId || ticket.userId !== BigInt(ctx.from?.id ?? 0)) {
      if (texts.notFoundText.trim()) await ctx.reply(texts.notFoundText);
      return;
    }
    if (ticket.status === FEEDBACK_TICKET_STATUS.CLOSED) {
      if (texts.ticketClosedText.trim()) await ctx.reply(texts.ticketClosedText);
      return;
    }
  }
  ctx.session.support = {
    stage,
    ...(ticketId ? { ticketId: String(ticketId) } : {}),
    userId: String(ctx.from?.id ?? ""),
  };
  await ctx.reply(render(stage === "ticket" ? texts.prompt : texts.appendPrompt, ctx), {
    reply_markup: cancelKeyboard(texts.cancelLabel),
  });
}

/** 结束输入阶段：清除等待状态并恢复原键盘（文案置空 = 只恢复键盘） */
async function finishInputStage(ctx: BotContext, deps: SupportRuntimeDeps, message: string): Promise<void> {
  ctx.session.support = undefined;
  if (message.trim()) {
    await ctx.reply(message, { reply_markup: deps.restoreMarkup(ctx) });
    return;
  }
  await ctx.reply("​", { reply_markup: deps.restoreMarkup(ctx) });
}

async function sendTicketList(ctx: BotContext, deps: SupportRuntimeDeps): Promise<void> {
  const from = ctx.from;
  if (!from) return;
  const texts = deps.resolveTexts(ctx);
  const tickets = await listFeedbackTicketsByUser(deps.botId, BigInt(from.id), TICKET_LIST_LIMIT);
  if (tickets.length === 0) {
    const empty = render(texts.emptyText, ctx);
    if (empty.trim()) await ctx.reply(empty);
    return;
  }
  const lines = [texts.listTitle.trim(), ""];
  const buttons: { text: string; callback_data: string }[][] = [];
  for (const ticket of tickets) {
    const summary =
      ticket.contentType === "text"
        ? snippet(ticket.text)
        : `${contentLabel(texts, ticket.contentType)}${ticket.text ? ` · ${snippet(ticket.text, 30)}` : ""}`;
    const vars = { id: String(ticket.id), status: statusLabel(texts, ticket.status), time: formatTicketTime(ticket.createdTime) };
    lines.push(renderMenuTemplate(texts.listLine, vars));
    if (summary) lines.push(`   ${summary}`);
    buttons.push([
      { text: renderMenuTemplate(texts.listButton, vars), callback_data: `${SUPPORT_CALLBACK_PREFIX}view:${String(ticket.id)}` },
    ]);
  }
  await ctx.reply(lines.join("\n"), { reply_markup: { inline_keyboard: buttons } });
}

/** 工单详情：原始消息（copyMessage 原样展示媒体）+ 全部往来 + 操作按钮 */
async function sendTicketDetail(ctx: BotContext, deps: SupportRuntimeDeps, ticketId: number): Promise<void> {
  const from = ctx.from;
  if (!from) return;
  const ticket = await getFeedbackTicket(BigInt(ticketId));
  const texts = deps.resolveTexts(ctx);
  if (!ticket || ticket.botId !== deps.botId || ticket.userId !== BigInt(from.id)) {
    if (texts.notFoundText.trim()) await ctx.reply(texts.notFoundText);
    return;
  }
  const replies = await listFeedbackReplies(ticket.id);
  if (ticket.contentType !== "text" && ticket.messageId !== null) {
    // 媒体类工单原样复现用户提交的消息（copyMessage 保留图片/视频/文件/语音）
    await ctx.api
      .copyMessage(Number(ticket.chatId), Number(ticket.chatId), ticket.messageId)
      .catch((error: unknown) => {
        console.warn(`[support] copyMessage ticket ${String(ticket.id)} failed:`, error);
      });
  }
  const header = renderMenuTemplate(texts.detailHeader, {
    id: String(ticket.id),
    status: statusLabel(texts, ticket.status),
    time: formatTicketTime(ticket.createdTime),
  });
  const type = contentLabel(texts, ticket.contentType);
  let body =
    ticket.contentType === "text"
      ? `\n\n${ticket.text ?? ""}`
      : `\n\n${ticket.text ? renderMenuTemplate(texts.mediaSummaryWithText, { type, text: ticket.text }) : renderMenuTemplate(texts.mediaSummary, { type })}`;
  if (replies.length > 0) {
    const history = replies.map((reply) =>
      renderMenuTemplate(reply.fromAdmin ? texts.staffLine : texts.userLine, {
        time: formatTicketTime(reply.createdTime),
        text: reply.fromAdmin || reply.contentType === "text" ? reply.text : contentLabel(texts, reply.contentType),
      }),
    );
    body += `\n\n${texts.historyHeader}\n${history.join("\n\n")}`;
  }
  const rows: { text: string; callback_data: string }[][] = [];
  if (ticket.status !== FEEDBACK_TICKET_STATUS.CLOSED) {
    rows.push([{ text: texts.appendLabel, callback_data: `${SUPPORT_CALLBACK_PREFIX}append:${String(ticket.id)}` }]);
    rows.push([{ text: texts.closeLabel, callback_data: `${SUPPORT_CALLBACK_PREFIX}close:${String(ticket.id)}` }]);
  }
  rows.push([{ text: texts.backLabel, callback_data: `${SUPPORT_CALLBACK_PREFIX}list` }]);
  await ctx.reply(`${header}${body}`, { reply_markup: { inline_keyboard: rows } });
}

function parseTicketId(value: string): number | null {
  return /^\d{1,15}$/.test(value) ? Number(value) : null;
}

/**
 * 运行时依赖注入中间件（createMenuBot 在菜单插件之前安装）：ctx.botSupport 供菜单插件的
 * 「客服支持」按钮动作、/support 指令与 TGAPI 对话流程统一读取。
 */
export function supportDepsMiddleware(deps: SupportRuntimeDeps) {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    ctx.botSupport = deps;
    await next();
  };
}

/**
 * 注册客服支持处理器（createMenuBot 调用，位于菜单插件之后、全部能力处理器之前）：
 * - 工单内容输入：会话中存在等待阶段时优先消费用户下一条私聊消息；
 * - 工单按钮回调（spt: 前缀原生 callback_data，非菜单插件格式）。
 */
export function registerSupportHandlers(bot: Bot<BotContext>, deps: SupportRuntimeDeps): void {
  // v4.0.9 用户在私聊中共享手机号（联系人消息）时记入会话，提交工单时可获取到则记录；消息继续放行
  bot.on("message:contact", async (ctx, next) => {
    const contact = ctx.msg?.contact;
    if (
      contact?.phone_number &&
      ctx.chat?.type === "private" &&
      ctx.from &&
      (!contact.user_id || contact.user_id === ctx.from.id)
    ) {
      ctx.session.supportPhone = contact.phone_number;
      console.log(`[support] bot #${String(deps.botId)} phone shared by user ${ctx.from.id}`);
    }
    await next();
  });
  bot.use(async (ctx, next) => {
    const stage = ctx.session?.support;
    if (!stage || !ctx.chat || ctx.chat.type !== "private" || !ctx.from || String(ctx.from.id) !== stage.userId) {
      await next();
      return;
    }
    // 回调（等待阶段中点了别的按钮）不在这里消费
    if (ctx.callbackQuery || !ctx.msg) {
      await next();
      return;
    }
    const texts = deps.resolveTexts(ctx);
    const text = (ctx.msg.text ?? "").trim();
    // 取消按钮 / 重开指令：结束等待阶段后放行（/start、/cancel 由后续处理器照常响应）
    if (text === texts.cancelLabel || text === "/cancel" || text === "/start") {
      const cancelled = text === texts.cancelLabel ? render(texts.cancelledText, ctx) : "";
      await finishInputStage(ctx, deps, cancelled);
      await next();
      return;
    }
    const content = extractSupportContent(ctx.msg);
    if (!content) {
      if (texts.unsupportedTypeText.trim()) await ctx.reply(texts.unsupportedTypeText);
      return;
    }
    let confirmed = "";
    if (stage.stage === "ticket") {
      await submitTicketFromMessage(ctx, deps);
      return;
    } else {
      const ticketId = parseTicketId(stage.ticketId ?? "");
      const ticket = ticketId === null ? null : await getFeedbackTicket(BigInt(ticketId));
      if (!ticket || ticket.botId !== deps.botId || ticket.userId !== BigInt(ctx.from.id) || ticket.status === FEEDBACK_TICKET_STATUS.CLOSED) {
        ctx.session.support = undefined;
        if (texts.appendClosedText.trim()) {
          await ctx.reply(texts.appendClosedText, { reply_markup: deps.restoreMarkup(ctx) });
        }
        return;
      }
      await appendFeedbackReply({
        ticketId: ticket.id,
        fromAdmin: false,
        contentType: content.contentType,
        text: content.text ?? "",
        fileId: content.fileId,
        messageId: ctx.msg.message_id,
      });
      console.log(`[support] bot #${String(deps.botId)} ticket #${String(ticket.id)} appended by user ${ctx.from.id}`);
      confirmed = render(texts.appendedText, ctx, { id: String(ticket.id) });
    }
    await finishInputStage(ctx, deps, confirmed);
  });

  bot.callbackQuery(new RegExp(`^${SUPPORT_CALLBACK_PREFIX}(.+)$`), async (ctx) => {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    if (ctx.chat?.type !== "private") {
      // 工单的提交与查看仅限私聊
      const notice = deps.resolveTexts(ctx).privateOnlyNotice.trim();
      await ctx.answerCallbackQuery(notice ? { text: notice, show_alert: true } : {});
      return;
    }
    await ctx.answerCallbackQuery();
    const data = ctx.match?.[1] ?? "";
    if (data === "new") {
      await startTicketInput(ctx, deps, "ticket");
      return;
    }
    if (data === "list") {
      await sendTicketList(ctx, deps);
      return;
    }
    const [action, rawId] = data.split(":");
    const ticketId = parseTicketId(rawId ?? "");
    if (!ticketId) {
      const notFound = deps.resolveTexts(ctx).notFoundText.trim();
      if (notFound) await ctx.reply(notFound);
      return;
    }
    if (action === "view") {
      await sendTicketDetail(ctx, deps, ticketId);
      return;
    }
    if (action === "append") {
      await startTicketInput(ctx, deps, "append", ticketId);
      return;
    }
    if (action === "close") {
      const ticket = await getFeedbackTicket(BigInt(ticketId));
      if (!ticket || ticket.botId !== deps.botId || ticket.userId !== BigInt(from.id)) {
        const notFound = deps.resolveTexts(ctx).notFoundText.trim();
        if (notFound) await ctx.reply(notFound);
        return;
      }
      await setFeedbackTicketStatus(ticket.id, FEEDBACK_TICKET_STATUS.CLOSED);
      const closed = render(deps.resolveTexts(ctx).closedText, ctx, { id: String(ticket.id) });
      if (closed.trim()) await ctx.reply(closed);
      await sendTicketDetail(ctx, deps, ticketId);
      return;
    }
    console.warn(`[support] bot #${String(deps.botId)} unknown callback "${data}" from user ${from.id}`);
  });
}
