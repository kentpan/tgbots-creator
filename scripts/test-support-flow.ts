/**
 * v4.0.8 冒烟测试：消息内嵌按钮「添加消息内嵌按钮」+ 客服支持 / 用户反馈（工单）全链路。
 * 独立临时数据库 + Mock Telegram API（不触碰真实库、不访问网络）；断言失败非零退出。
 * 运行：npx tsx scripts/test-support-flow.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Bot, Context, Keyboard, session } from "grammy";
import type { InlineKeyboardButton, Update } from "grammy/types";
import { getDatabase } from "@/database/client";
import { runDatabaseInit } from "@/database/bootstrap";
import {
  appendFeedbackReply,
  createFeedbackTicket,
  deleteFeedbackTicket,
  ensureFeedbackTables,
  getFeedbackTicket,
  listFeedbackReplies,
  listFeedbackTickets,
  listFeedbackTicketsByUser,
  setFeedbackTicketStatus,
  FEEDBACK_TICKET_STATUS,
} from "@/database/feedback-operations";
import {
  buildBotMenu,
  collectKeyboardReplyButtons,
  createMenuCommandRegistry,
  KEYBOARD_REPLY_MENU_PREFIX,
  MENU_ROOT_ID,
  parseBotMenuConfig,
  renderMenuMarkup,
  REPLY_MENU_PREFIX,
  validateMenuConfig,
  type MenuNode,
} from "@/services/bot-menu";
import { countMenuStats, type MenuButtonAction } from "@/services/menu-config";
import { parseCustomKeyboardConfig } from "@/services/custom-keyboard";
import {
  clickedButtonText,
  extractSupportContent,
  openSupportMenu,
  registerSupportHandlers,
  resolveSupportTextsForBot,
  supportDepsMiddleware,
  SUPPORT_CALLBACK_PREFIX,
} from "@/bot/handlers/support";
import type { BotContext } from "@/bot/context";
import type { BotSessionData } from "@/bot/session-storage";
import { SUPPORT_TEXT_DEFAULTS, SUPPORT_TEXT_DEFAULTS_EN } from "@/services/support-texts";

const tempDir = mkdtempSync(path.join(tmpdir(), "tguard-support-"));
process.env.DATABASE_URI = `file:${path.join(tempDir, "test.db")}`;

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${label}${detail !== undefined ? ` :: ${JSON.stringify(detail)}` : ""}`);
  }
}

/** 内嵌按钮的 callback_data（URL 型按钮无此字段 = 空串） */
function callbackDataOf(button: InlineKeyboardButton | undefined): string {
  return button && "callback_data" in button ? button.callback_data : "";
}

const BOT_ID = 9201n;
const USER_ID = 10001n;

/** Mock Telegram API：记录每次调用的 method + payload，按 method 返回最小可用结果 */
interface ApiCall {
  method: string;
  payload: Record<string, unknown>;
}
function createMockApi() {
  const calls: ApiCall[] = [];
  let nextMessageId = 100;
  const fetchMock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = url.pathname.split("/").pop() ?? "";
    let payload: Record<string, unknown> = {};
    if (typeof init?.body === "string" && init.body) payload = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ method, payload });
    let result: unknown = true;
    if (method === "getMe") {
      result = { id: 42, is_bot: true, first_name: "Test", username: "test_bot" };
    } else if (method.startsWith("send") || method === "copyMessage" || method.startsWith("edit")) {
      nextMessageId += 1;
      result = { message_id: nextMessageId, chat: { id: Number(USER_ID), type: "private" }, text: "" };
    }
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchMock };
}

function privateMessage(text: string, userId = Number(USER_ID)): Update {
  return {
    update_id: Math.floor(Math.random() * 1e9),
    message: {
      message_id: Math.floor(Math.random() * 1e6),
      from: { id: userId, is_bot: false, first_name: "测试", username: "tester" },
      chat: { id: userId, type: "private", first_name: "测试" },
      date: Math.floor(Date.now() / 1000),
      text,
    },
  };
}

function callbackQuery(data: string, buttonText: string, userId = Number(USER_ID)): Update {
  return {
    update_id: Math.floor(Math.random() * 1e9),
    callback_query: {
      id: String(Math.floor(Math.random() * 1e9)),
      from: { id: userId, is_bot: false, first_name: "测试", username: "tester" },
      message: {
        message_id: 50,
        from: { id: 42, is_bot: true, first_name: "Test", username: "test_bot" },
        chat: { id: userId, type: "private", first_name: "测试" },
        date: Math.floor(Date.now() / 1000),
        reply_markup: { inline_keyboard: [[{ text: buttonText, callback_data: data }]] },
      },
      chat_instance: "1",
      data,
    },
  };
}

const attached: MenuNode = {
  rows: [
    {
      id: "att-row-1",
      buttons: [
        { id: "att-b1", text: "查看详情", action: { type: "reply", text: "详情内容", content: { type: "text", text: "详情内容", mediaUrl: "", items: [] } } },
        { id: "att-b2", text: "子菜单", action: { type: "submenu" }, submenu: { rows: [{ id: "att-sub-row", buttons: [{ id: "att-b3", text: "返回", action: { type: "back" } }] }] } },
      ],
    },
  ],
};

async function main(): Promise<void> {
  console.log("== 1. 配置解析 / 校验 / 统计 ==");
  const rawConfig = JSON.stringify({
    content: { type: "text", text: "主菜单" },
    root: {
      rows: [
        {
          id: "row-1",
          buttons: [
            {
              id: "btn-reply",
              text: "发送带按钮的消息",
              action: { type: "reply", text: "你好", content: { type: "text", text: "你好", mediaUrl: "", items: [] }, inlineButtons: attached },
            },
            { id: "btn-support", text: "用户反馈", action: { type: "support" } },
          ],
        },
      ],
    },
  });
  const parsed = parseBotMenuConfig(rawConfig);
  const replyButton = parsed.root.rows[0].buttons[0];
  check("parse 保留 inlineButtons", Boolean(replyButton.action.inlineButtons && replyButton.action.inlineButtons.rows[0].buttons.length === 2));
  check("parse 保留 support 动作", parsed.root.rows[0].buttons[1].action.type === "support");
  const stats = countMenuStats(parsed.root);
  check("countMenuStats 计入附加按钮（2 + 3 = 5）", stats.buttons === 5, stats);
  const validation = validateMenuConfig(parsed);
  check("validateMenuConfig 通过", validation.ok, validation);
  const invalid = parseBotMenuConfig(
    JSON.stringify({
      root: {
        rows: [
          {
            id: "r",
            buttons: [
              {
                id: "b",
                text: "x",
                action: {
                  type: "reply",
                  text: "x",
                  inlineButtons: { rows: [{ id: "rr", buttons: [{ id: "bb", text: "坏链接", action: { type: "url", url: "not-a-url" } }] }] },
                },
              },
            ],
          },
        ],
      },
    }),
  );
  const invalidResult = validateMenuConfig(invalid);
  check("validateMenuConfig 校验附加按钮内的坏链接", !invalidResult.ok && invalidResult.reason.includes("坏链接") && invalidResult.reason.includes("消息内嵌按钮"), invalidResult);

  console.log("== 2. 菜单树构建（附加内嵌按钮 + 键盘按钮附加内嵌按钮注册） ==");
  const keyboardConfig = parseCustomKeyboardConfig({
    options: { resize: true, persistent: true, oneTime: false, inputPlaceholder: "" },
    root: {
      rows: [
        {
          id: "kb-row",
          buttons: [
            {
              id: "kb-reply",
              text: "键盘按钮",
              kind: "text",
              style: "default",
              action: { type: "reply", text: "键盘回复", content: { type: "text", text: "键盘回复", mediaUrl: "", items: [] }, inlineButtons: attached },
            },
          ],
        },
      ],
    },
  });
  check("键盘配置解析保留 inlineButtons", Boolean(keyboardConfig?.root.rows[0].buttons[0].action?.inlineButtons));
  const keyboardReplyButtons = collectKeyboardReplyButtons(keyboardConfig);
  check("键盘附加按钮遍历编号 = 0", keyboardReplyButtons.length === 1 && keyboardReplyButtons[0].menuId === `${KEYBOARD_REPLY_MENU_PREFIX}0`, keyboardReplyButtons);
  const menu = buildBotMenu(parsed, createMenuCommandRegistry(), undefined, keyboardReplyButtons.map((entry) => entry.button.action?.inlineButtons as MenuNode));
  check("附加内嵌按钮菜单已注册（tg:reply:0）", menu.at(`${REPLY_MENU_PREFIX}0`) !== undefined);
  check("键盘附加内嵌按钮菜单已注册（tg:kbreply:0）", menu.at(`${KEYBOARD_REPLY_MENU_PREFIX}0`) !== undefined);

  console.log("== 3. 文案解析 ==");
  const zhTexts = resolveSupportTextsForBot({ texts: { support_welcome: "自定义欢迎" } }, "zh");
  check("普通机器人：覆盖 welcome，其余默认", zhTexts.welcome === "自定义欢迎" && zhTexts.submitLabel === SUPPORT_TEXT_DEFAULTS.submitLabel);
  const tgTexts = resolveSupportTextsForBot({ tgapi: { enabled: true, texts: { en: { supportWelcome: "EN welcome" } } } }, "en");
  check("TGAPI：按语言覆盖（en 默认英文）", tgTexts.welcome === "EN welcome" && tgTexts.prompt === SUPPORT_TEXT_DEFAULTS_EN.prompt, tgTexts);

  console.log("== 4. 消息内容提取 ==");
  const textContent = extractSupportContent({ message_id: 1, chat: { id: 1, type: "private" }, text: "你好", date: 1, from: { id: 1, is_bot: false, first_name: "a" } } as never);
  check("文字消息", textContent?.contentType === "text" && textContent.text === "你好");
  const photoContent = extractSupportContent({ message_id: 1, chat: { id: 1, type: "private" }, photo: [{ file_id: "f1", width: 1, height: 1 }], caption: "截图", date: 1 } as never);
  check("图片消息（file_id + caption）", photoContent?.contentType === "photo" && photoContent.fileId === "f1" && photoContent.text === "截图", photoContent);
  const unsupported = extractSupportContent({ message_id: 1, chat: { id: 1, type: "private" }, location: { latitude: 1, longitude: 1 }, date: 1 } as never);
  check("不支持的消息类型返回 null", unsupported === null);

  console.log("== 5. 数据层 ==");
  await runDatabaseInit();
  await ensureFeedbackTables();
  const ticketId = await createFeedbackTicket({
    botId: BOT_ID, userId: USER_ID, chatId: USER_ID, username: "tester", firstName: "测试",
    contentType: "text", text: "登录失败", fileId: null, messageId: 11,
  });
  let ticket = await getFeedbackTicket(ticketId);
  check("创建工单（open）", ticket?.status === "open" && ticket?.text === "登录失败", ticket);
  await appendFeedbackReply({ ticketId, fromAdmin: true, adminId: 1n, adminUsername: "admin", contentType: "text", text: "已处理", messageId: 12 });
  ticket = await getFeedbackTicket(ticketId);
  check("客服回复后状态 = replied", ticket?.status === "replied" && ticket?.replyCount === 1, ticket);
  await appendFeedbackReply({ ticketId, fromAdmin: false, contentType: "text", text: "还有问题", messageId: 13 });
  ticket = await getFeedbackTicket(ticketId);
  check("用户补充后状态 = open", ticket?.status === "open" && ticket?.replyCount === 2, ticket);
  const mine = await listFeedbackTicketsByUser(BOT_ID, USER_ID);
  check("我的工单列表（仅本人 + 本机器人）", mine.length === 1 && mine[0].id === ticketId, mine);
  check("其他用户看不到", (await listFeedbackTicketsByUser(BOT_ID, 99999n)).length === 0);
  const listed = await listFeedbackTickets({ status: FEEDBACK_TICKET_STATUS.OPEN, page: 1, pageSize: 20 });
  check("后台列表按状态筛选", listed.total === 1 && listed.rows[0].id === ticketId, listed);
  const keywordListed = await listFeedbackTickets({ keyword: "登录", page: 1, pageSize: 20 });
  check("后台列表关键词搜索", keywordListed.total === 1, keywordListed);
  check("setFeedbackTicketStatus(closed)", await setFeedbackTicketStatus(ticketId, FEEDBACK_TICKET_STATUS.CLOSED));
  const replies = await listFeedbackReplies(ticketId);
  check("往来记录顺序", replies.length === 2 && replies[0].fromAdmin && !replies[1].fromAdmin, replies);
  const deleteOk = await deleteFeedbackTicket(ticketId);
  check("删除工单", deleteOk && (await getFeedbackTicket(ticketId)) === null && (await listFeedbackReplies(ticketId)).length === 0);
  const db = await getDatabase();
  console.log(`  database: ${db.kind} ${db.displayPath}`);

  console.log("== 6. 客服支持交互全链路（Mock Telegram API） ==");
  const api = createMockApi();
  const bot = new Bot<BotContext>("123456789:TEST", {
    client: { apiRoot: "https://api.telegram.org", fetch: api.fetchMock as never },
  });
  bot.use(session<BotSessionData, BotContext>({ initial: (): BotSessionData => ({}) }));
  const registry = createMenuCommandRegistry();
  bot.use(
    supportDepsMiddleware({
      botId: BOT_ID,
      resolveTexts: () => resolveSupportTextsForBot({}, "zh"),
      botUsername: "test_bot",
      botName: "测试机器人",
      restoreMarkup: () => new Keyboard().text("主键盘按钮").resized(),
    }),
  );
  const instanceMenu = buildBotMenu(parsed, registry);
  bot.use(instanceMenu);
  bot.use(async (ctx, next) => {
    ctx.botMenu = instanceMenu;
    await next();
  });
  const restoreKeyboard = new Keyboard().text("主键盘按钮").resized();
  registerSupportHandlers(bot, {
    botId: BOT_ID,
    resolveTexts: () => resolveSupportTextsForBot({}, "zh"),
    botUsername: "test_bot",
      botName: "测试机器人",
    restoreMarkup: () => restoreKeyboard,
  });
  bot.catch((error) => {
    failures += 1;
    console.error("FAIL  bot error:", error.error);
  });
  await bot.init();
  // 官方菜单插件回调：callback_data 必须携带插件渲染的布局哈希（否则按过期菜单处理），经 renderMenuMarkup 取真实值
  const markup = await renderMenuMarkup(parsed, bot, registry);
  const supportButton = markup.inline_keyboard.flat().find((button) => button.text === "用户反馈");
  check("内嵌按钮「用户反馈」已渲染（support 动作）", callbackDataOf(supportButton).startsWith(`${MENU_ROOT_ID}/`), supportButton);
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(callbackDataOf(supportButton), "用户反馈"));
  const openCalls = api.calls.filter((call) => call.method === "sendMessage");
  check("入口消息：标题跟随按钮名 + 欢迎正文 + 两个内嵌按钮", openCalls.length === 1 && String(openCalls[0].payload.text).includes("用户反馈") && String(openCalls[0].payload.text).includes("提交工单") && JSON.stringify(openCalls[0].payload.reply_markup).includes(`${SUPPORT_CALLBACK_PREFIX}new`), openCalls);
  check("clickedButtonText 识别被点击按钮", clickedButtonText(new Context(callbackQuery("x", "用户反馈"), bot.api, bot.botInfo)) === "用户反馈");

  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}new`, "提交工单"));
  const promptCall = api.calls.find((call) => call.method === "sendMessage");
  check("点击提交工单：发送提示 + 取消键盘", Boolean(promptCall && JSON.stringify(promptCall.payload.reply_markup).includes("❌ 取消")), promptCall);
  await bot.handleUpdate(privateMessage("登录后提示错误"));
  const submittedCall = api.calls.filter((call) => call.method === "sendMessage").at(-1);
  const newTicket = (await listFeedbackTicketsByUser(BOT_ID, USER_ID))[0];
  check("用户发送消息 = 提交工单（落库）", Boolean(newTicket && newTicket.text === "登录后提示错误"), newTicket);
  check("提交成功回复含工单编号并恢复键盘", Boolean(submittedCall && String(submittedCall.payload.text).includes(String(newTicket?.id)) && JSON.stringify(submittedCall.payload.reply_markup).includes("主键盘按钮")), submittedCall);

  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}list`, "我的工单"));
  const listCall = api.calls.filter((call) => call.method === "sendMessage").at(-1);
  check("我的工单列表含工单与详情按钮", Boolean(listCall && JSON.stringify(listCall.payload.reply_markup).includes(`${SUPPORT_CALLBACK_PREFIX}view:${String(newTicket?.id)}`)), listCall);
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}view:${String(newTicket?.id)}`, "查看"));
  const detailCall = api.calls.filter((call) => call.method === "sendMessage").at(-1);
  check("工单详情含补充说明 / 关闭按钮", Boolean(detailCall && JSON.stringify(detailCall.payload.reply_markup).includes(`${SUPPORT_CALLBACK_PREFIX}append:`) && JSON.stringify(detailCall.payload.reply_markup).includes(`${SUPPORT_CALLBACK_PREFIX}close:`)), detailCall);
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}close:${String(newTicket?.id)}`, "关闭"));
  check("关闭工单", (await getFeedbackTicket(newTicket!.id))?.status === "closed");
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}append:${String(newTicket?.id)}`, "补充"));
  check(
    "已关闭工单不可补充",
    !api.calls.some((call) => call.method === "sendMessage" && JSON.stringify(call.payload.reply_markup ?? null).includes("❌ 取消")),
  );

  console.log("== 7. 取消提交 / 群内仅引导私聊 / 机器人名称与手机号记录 ==");
  await deleteFeedbackTicket(newTicket!.id);
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}new`, "提交工单"));
  await bot.handleUpdate(privateMessage("❌ 取消"));
  const cancelCall = api.calls.filter((call) => call.method === "sendMessage").at(-1);
  check("取消：回复已取消并恢复键盘", Boolean(cancelCall && String(cancelCall.payload.text).includes("已取消") && JSON.stringify(cancelCall.payload.reply_markup).includes("主键盘按钮")), cancelCall);
  const groupUpdate: Update = {
    update_id: 1,
    callback_query: {
      id: "9",
      from: { id: Number(USER_ID), is_bot: false, first_name: "测试" },
      message: { message_id: 1, from: { id: 42, is_bot: true, first_name: "T" }, chat: { id: -100123, type: "supergroup", title: "群" }, date: 1 },
      chat_instance: "1",
      data: `${SUPPORT_CALLBACK_PREFIX}list`,
    },
  };
  api.calls.length = 0;
  await bot.handleUpdate(groupUpdate);
  check("群内点击工单按钮不发送列表", !api.calls.some((call) => call.method === "sendMessage"));
  const groupCtx = new Context(groupUpdate, bot.api, bot.botInfo) as unknown as BotContext;
  groupCtx.botSupport = { botId: BOT_ID, resolveTexts: () => resolveSupportTextsForBot({}, "zh"), botUsername: "test_bot", botName: "测试机器人", restoreMarkup: () => restoreKeyboard };
  await openSupportMenu(groupCtx, "客服支持");
  const groupPromptCall = api.calls.find((call) => call.method === "sendMessage");
  const guideCall = api.calls.find((call) => call.method === "sendMessage");
  check("群内入口：引导私聊（附打开私聊按钮）", Boolean(guideCall && JSON.stringify(guideCall.payload.reply_markup).includes("https://t.me/test_bot")), guideCall);
  // v4.0.9：工单仅限私聊 —— 群内点击「提交工单」只弹私聊提示，不发送消息、不成单
  api.calls.length = 0;
  const beforeTickets = (await listFeedbackTickets({ page: 1, pageSize: 100 })).total;
  await bot.handleUpdate({
    update_id: 2,
    callback_query: {
      id: "10",
      from: { id: Number(USER_ID), is_bot: false, first_name: "测试" },
      message: { message_id: 1, from: { id: 42, is_bot: true, first_name: "T" }, chat: { id: -100123, type: "supergroup", title: "群" }, date: 1 },
      chat_instance: "1",
      data: `${SUPPORT_CALLBACK_PREFIX}new`,
    },
  });
  check("群内点击「提交工单」：不发送消息、不成单", !api.calls.some((call) => call.method === "sendMessage") && (await listFeedbackTickets({ page: 1, pageSize: 100 })).total === beforeTickets, api.calls);
  // 私聊中共享手机号后提交工单：记录接收机器人名称与手机号
  await bot.handleUpdate({
    update_id: 4,
    message: {
      message_id: 603,
      from: { id: Number(USER_ID), is_bot: false, first_name: "测试", username: "tester" },
      chat: { id: Number(USER_ID), type: "private", first_name: "测试" },
      date: 1,
      contact: { phone_number: "+8613800138000", first_name: "测试", user_id: Number(USER_ID) },
    },
  });
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(`${SUPPORT_CALLBACK_PREFIX}new`, "提交工单"));
  await bot.handleUpdate(privateMessage("带手机号的反馈"));
  const phoneTicket = (await listFeedbackTickets({ page: 1, pageSize: 100 })).rows.find((row) => row.text === "带手机号的反馈");
  check("工单记录接收机器人名称与手机号（私聊共享联系人后）", Boolean(phoneTicket && phoneTicket.botName === "测试机器人" && phoneTicket.phone === "+8613800138000"), phoneTicket && { botName: phoneTicket.botName, phone: phoneTicket.phone });

  console.log("== 8. 「发送一条消息」附加内嵌按钮：消息携带 + 附加按钮回调路由 ==");
  const replyButtonMarkup = markup.inline_keyboard.flat().find((button) => button.text === "发送带按钮的消息");
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(callbackDataOf(replyButtonMarkup), "发送带按钮的消息"));
  const replyCall = api.calls.find((call) => call.method === "sendMessage" && call.payload.text === "你好");
  const attachedKeyboard = (replyCall?.payload.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
  check("回复消息底部携带附加内嵌按钮（2 个）", Boolean(attachedKeyboard && attachedKeyboard[0]?.length === 2), attachedKeyboard);
  check("附加按钮 callback_data 指向已注册菜单 tg:reply:0", Boolean(attachedKeyboard?.[0]?.[0]?.callback_data?.startsWith(`${REPLY_MENU_PREFIX}0/`)), attachedKeyboard?.[0]?.[0]);
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(attachedKeyboard?.[0]?.[0]?.callback_data ?? "", "查看详情"));
  check("点击附加按钮「查看详情」= 执行其回复动作", api.calls.some((call) => call.method === "sendMessage" && call.payload.text === "详情内容"), api.calls);
  api.calls.length = 0;
  await bot.handleUpdate(callbackQuery(attachedKeyboard?.[0]?.[1]?.callback_data ?? "", "子菜单"));
  const navCall = api.calls.find((call) => call.method === "editMessageReplyMarkup");
  const navKeyboard = (navCall?.payload.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard;
  check("附加按钮「子菜单」= 同一消息内切换到子菜单（含返回按钮）", Boolean(navKeyboard && navKeyboard.flat().some((button) => button.text === "返回")), navCall);
}

main()
  .then(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (failures > 0) {
      console.error(`\n${failures} 项断言失败`);
      process.exit(1);
    }
    console.log("\nALL PASSED");
  })
  .catch((error: unknown) => {
    console.error("test crashed:", error);
    process.exit(1);
  });
