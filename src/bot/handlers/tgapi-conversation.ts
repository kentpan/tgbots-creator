import { type Bot, type Context, type MiddlewareFn } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";
import { buildConversationStorage, type StorageAdapterLike } from "../session-storage";
import {
  conversations,
  createConversation,
  type Conversation,
  type ConversationFlavor,
} from "@grammyjs/conversations";
import type { BotContext } from "../context";
import {
  consumeTgApiUnlock,
  getTgApiBotUser,
  getTgApiUnlock,
  saveTgApiBotUser,
} from "@/database/operations";
import {
  countCustomKeyboardStats,
  platformKeyboard,
  renderCustomKeyboardMarkup,
  requestContactKeyboard,
  type CustomKeyboardButton,
  type CustomKeyboardConfig,
} from "@/services/custom-keyboard";
import { TGAPI_APP_PLATFORMS } from "@/services/tgapi-config";
import {
  isValidTgApiPlatformValue,
  renderMenuTemplate,
  varsFromContext,
  type MenuButtonAction,
  type MenuTgApiResponse,
} from "@/services/menu-config";
import {
  deriveTgApiShortName,
  negotiateTgApiLang,
  renderTgApiTextTemplate,
  resolveTgApiTexts,
  resolveTgApiSystemTexts,
  tgApiPlatformLabels,
  type TgApiBotConfig,
  type TgApiLang,
} from "@/services/tgapi-config";
import {
  renderBotTextTemplate,
  resolveBotText,
  type BotTextSource,
} from "@/services/bot-messages";
import { resolveTgApiLanguageValue } from "@/services/tgapi-language";
import type { TgOrgScrapeResult } from "@/services/my-telegram-org";
import {
  createTgApiApp,
  getTgApiApp,
  sendTgApiLoginCode,
  verifyTgApiLoginCode,
  type TgApiFlowTransport,
} from "@/services/tgapi-apply-transport";
import type { TgapiAlreadyApplied } from "@/services/tgapi-proxy";
import {
  briefError,
  buildAlreadyAppliedHTML,
  buildAppResultHTML,
  classifyTgApiFlowError,
  extractPhoneNumber,
  extractTgWebLoginCode,
} from "@/services/tgapi-flow-text";
import {
  checkTgApiGateBan,
  checkTgApiGateMethod,
  clearTgApiGateBanFails,
  persistTgApiUnlock,
  recordTgApiGateFailAndBan,
  sendTgApiStarsInvoice,
  verifyTgApiUnlockCode,
} from "../tgapi-gate";
import { ensureGateUnlocked } from "@/bot/composers/gate";
import { startMenuVerifyFlow } from "@/bot/handlers/menu-verify";
import { openSupportMenu } from "@/bot/handlers/support";
import { findKeyboardButtonByText, findKeyboardParentRowsByText } from "@/services/custom-keyboard";
import type { Keyboard as KeyboardMarkup } from "grammy";
import type { BotFeatureConfig } from "@/services/bot-feature-config";
import { collectKeyboardReplyButtons, type MenuCommandRegistry } from "@/services/bot-menu";
import { hasInlineButtons } from "@/services/menu-config";

/** v4.0.9：发送一条可配置文案；文案置空 = 不发送（返回 undefined，调用方按需处理） */
async function sayText(
  target: { reply: (text: string, other?: Parameters<Context["reply"]>[1]) => ReturnType<Context["reply"]> },
  text: string,
  other?: Parameters<Context["reply"]>[1],
): Promise<ReturnType<Context["reply"]> | undefined> {
  if (!text.trim()) return undefined;
  return target.reply(text, other);
}

/**
 * TGAPI 申请机器人 · 自定义键盘对话流程（v2.2.2；v2.2.7 入口门禁）：
 *
 * 工作流（@grammyjs/conversations 驱动，门禁 = tgapi-gate.ts 通用组件）：
 *
 *   /start 启动机器人 → 【入口门禁】门禁已配置且未验证：固定的可配置信息内容
 *   （unlockPrompt）+ 内嵌按钮（gateButton）→ 点击按钮输入解锁验证码（或直接文本
 *   宽松通道）→ 外部 API 真实核验 → 通过后调起主键盘（键盘常驻输入框下方）
 *   → 点击键盘按钮（= 发送按钮文本）→ 动作分发
 *      【通用门禁中间件步】按钮声明 tgapi_unlock 且未解锁 → 门禁组件
 *      （captcha = 输码真实外部 API 核验 / stars = 发票 + 支付；配置缺失绝不放行）
 *   → 🗝 创建API：已创建检测 → 手机号（request_contact 授权或手输）→ 输入/解析登录码
 *      → my.telegram.org 登录抓取/自动创建 APP（APP 参数 = 设置Title/设置Description/
 *        设置平台 的会话预配置 > 管理端默认值，平台未预配置时随机选一）→ 返回 api_id/api_hash
 *   → 🗂 我的API / 📱 设置平台 / ✅ 语言 / 🆘 帮助 / 🎫 客服支持 / ✏️ 设置Title / 📝 设置Description
 *   → 任意阶段 /start 重入（整段流程从头开始，门禁已解锁则直达主键盘）
 *
 * v2.2.7 变更：
 * - 门禁升级为入口门禁（核心）：门禁已配置（captcha 绑定验证方式 / stars 金额≥1）
 *   即在 /start 与任意私聊消息入口生效 —— 未验证用户统一先看到门禁消息+内嵌按钮，
 *   验证通过后才调起自定义键盘；门禁未配置 = 不启用，行为与旧版一致。
 * - 门禁消息新增内嵌按钮（文案 gateButton 可配置），点击后进入输码验证
 *  （unlockCodePrompt 可配置）；直接文本仍走宽松通道核验（与内嵌按钮模式一致）。
 * - 历史门禁消息的按钮永不失联：无活跃对话时由专用 callback 处理器接住
 *  （已解锁 → 重发主键盘；未解锁 → 重新进入对话重走门禁）。
 *
 * 互斥条件：本流程仅在 tgapi.customKeyboard 配置非空时启用（registerTgApiHandlers
 * 分支），此时消息内嵌按钮完全不渲染；清空键盘配置即回到内嵌按钮模式。
 */

export const TGAPI_CONVERSATION_ID = "tgapi-main";

/**
 * v4.0.6 对话状态版本（关键自愈机制）：
 * conversations 插件把对话执行记录持久化到 D1，部署新代码后若对话函数控制流有变，
 * 旧状态的 op 序列与新代码不匹配 → 重放抛 "Bad replay, expected op 'external'"
 * → 整个更新处理中断，用户发任何消息都无回复（线上实测）。
 * 对话体逻辑变更时必须递增本版本号：storage key 随之变化，旧状态自然失联
 * （视为无活跃对话，用户重新 /start 即可），绝不重放不兼容状态。
 */
const TGAPI_FLOW_VERSION = 5;

/**
 * 活跃对话状态注册表（botId → storage adapter + prefix）：
 * 供全局错误边界在捕获 "Bad replay" 时清除损坏的对话状态（自愈兜底）。
 */
const conversationStateRegistry = new Map<
  string,
  { adapter: StorageAdapterLike; prefix: string }
>();

/** 清除指定 bot+chat 的对话状态（Bad replay 自愈；找不到注册信息返回 false） */
export async function clearTgApiConversationState(
  botId: bigint,
  chatId: number,
): Promise<boolean> {
  const entry = conversationStateRegistry.get(String(botId));
  if (!entry) return false;
  await entry.adapter.delete(`${entry.prefix}${String(chatId)}`);
  console.log(
    `TGAPI conversation state cleared for bot ${botId} chat ${chatId} (Bad replay recovery)`,
  );
  return true;
}

/** 键盘模式门禁消息内嵌按钮 callback（v2.2.7）：点击进入验证；历史按钮由兜底处理器接住 */
const TGAPI_GATE_CALLBACK = "tgapi:gate";

/** 对话上下文（conversations 插件 flavor） */
type ConvCtx = ConversationFlavor<BotContext>;


/** 门禁前置回退（deps.feature 未传入时按「门禁关闭」处理 —— 不拦即放行） */
function parseBotFeatureConfigFallback(): BotFeatureConfig {
  return {
    menu: { enabled: false },
    gateMenuRequired: false,
    gateKeyboardRequired: false,
    gateCommandsRequired: false,
    gateCommandsRelock: false,
    commands: { enabled: false, commandIds: [] },
    keyboard: { enabled: false },
    gate: { enabled: false, verificationMethodId: null },
    joinVerify: { enabled: false, mode: "verify", methodId: null, override: {} },
    commandInteraction: { privateReply: false, lockUser: false },
    checkin: { enabled: false, basePoints: 5, streakBonus: 2, maxStreakBonus: 10 },
    keywords: { enabled: false },
    moderation: { enabled: false, action: "both", warnText: null },
    adBot: { enabled: false, campaignIds: [] },
    interfaceMode: "inline",
  } as BotFeatureConfig;
}

/** 对话流内子函数的目标上下文（wait 返回的 FilteredContext 与主 ctx 的公共结构） */
type FlowCtx = {
  reply: ConvCtx["reply"];
  api: ConvCtx["api"];
  from?: ConvCtx["from"];
  chat?: ConvCtx["chat"];
  msg?: ConvCtx["msg"];
  message?: ConvCtx["message"];
};

export interface TgApiConversationDeps {
  cfg: TgApiBotConfig;
  botId: bigint;
  keyboard: CustomKeyboardConfig;
  /** v2.3 指令注册表（键盘按钮「执行指令」动作真实执行；与手输 /指令 同源） */
  registry?: MenuCommandRegistry;
  /** v2.3 机器人功能配置（键盘按钮「门禁解锁」/键盘面板门禁开关前置校验） */
  feature?: BotFeatureConfig;
  /** v4.0.9 机器人共享文案源（键盘按钮「指令不可用/链接不可用/内容为空」等提示按语言取值） */
  textSource: BotTextSource;
}

/** 子流程返回状态：done=回主键盘继续 / restart=整体重来（等价 /start） */
type StepResult = "done" | "restart";

/** /start 文本判定（对话内任意 wait 收到 /start 都触发整体重入） */
function isRestart(ctx: { msg?: { text?: string } }): boolean {
  return (ctx.msg?.text?.trim() ?? "") === "/start";
}

/** 双语槽位文案取值（优先用户语言，为空回落另一语言） */
function slotText(template: MenuTgApiResponse | undefined, lang: TgApiLang): string {
  if (!template) return "";
  return (
    (lang === "zh" ? template.zh : template.en).trim() ||
    (lang === "zh" ? template.en : template.zh).trim()
  );
}

/** TGAPI 固定指令 → 功能名映射（指令 /xxx 与键盘按钮等价；/skip 已移除） */
const COMMAND_FUNC_MAP: Record<string, string> = {
  "/start": "start",
  "/createapi": "create",
  "/myapi": "my",
  "/setplatform": "platform",
  "/language": "language",
  "/help": "help",
  "/support": "support",
  "/settitle": "settitle",
  "/setdescription": "setdescription",
};

/**
 * 注册自定义键盘对话流程（TGAPI customKeyboard 模式专用）：
 * conversations 中间件 + 对话体 + /start 入口 + 私聊消息兜底进入。
 */
export async function registerTgApiConversation(bot: Bot<BotContext>, deps: TgApiConversationDeps): Promise<void> {
  // v2.3.1 关键修复：conversations 默认用模块级内存 Map 存对话状态。Cloudflare
  // Webhook（无常驻进程）下，手机号→发码在同一请求完成，但用户输入登录码是下一次
  // 请求/另一个 isolate → 内存状态丢失 → 对话未命中 → 登录码被兜底 handler 当普通
  // 消息重开对话 → 永远不走 verify-code（用户看到「输入登录码没反应」）。
  // 这里注入与 session 同源的持久化 storage（D1/R2/S3/sqlite），跨请求恢复对话。
  let convStorage: unknown;
  try {
    const built = await buildConversationStorage(deps.botId, TGAPI_FLOW_VERSION);
    if (built) {
      convStorage = built.storage;
      // 注册到模块级 registry：全局错误边界捕获 "Bad replay" 时据此清除损坏状态
      const storageShape = built.storage as {
        adapter: StorageAdapterLike;
        prefix: string;
      };
      conversationStateRegistry.set(String(deps.botId), {
        adapter: storageShape.adapter,
        prefix: storageShape.prefix,
      });
      console.log(`TGAPI bot #${deps.botId} conversation storage 已持久化: ${built.detail}`);
    }
  } catch (error) {
    console.warn(`TGAPI bot #${deps.botId} conversation storage 构建失败, 退化为内存:`, error);
  }
  // conversations 中间件会为 ctx 附加 ConversationFlavor（.conversation）；
  // Bot<BotContext> 的 use 形参不含该 flavor（运行时由插件注入）—— 类型上按官方
  // 自定义上下文模式做显式泛型 + 收窄（其余处理器仍使用全局 BotContext 类型）。
  bot.use(conversations<BotContext, ConvCtx>(convStorage ? { storage: convStorage as never } : undefined) as unknown as MiddlewareFn<BotContext>);
  bot.use(
    createConversation<BotContext, ConvCtx>(
      (conversation, ctx) => tgapiMainFlow(conversation, ctx, deps),
      TGAPI_CONVERSATION_ID,
    ) as unknown as MiddlewareFn<BotContext>,
  );

  // /start 启动机器人（私聊 = 重发主键盘消息进入对话；群组 = 引导私聊完成）
  bot.command("start", async (ctx) => {
    const chatType = ctx.chat?.type;
    if (chatType === "private") {
      ctx.session.tgapiFlowEntry = "start";
      await (ctx as ConvCtx).conversation.enter(TGAPI_CONVERSATION_ID);
      return;
    }
    if (chatType === "group" || chatType === "supergroup") {
      const lang = negotiateTgApiLang(deps.cfg, ctx.session.tgapiLang, ctx.from?.language_code);
      const username = bot.isInited() ? bot.botInfo.username : (await bot.api.getMe()).username;
      const groupTexts = resolveTgApiTexts(deps.cfg, lang);
      await sayText(ctx, groupTexts.groupStartHint, {
        reply_markup: {
          inline_keyboard: [[{ text: groupTexts.openChatButton, url: `https://t.me/${username}` }]],
        },
      });
    }
  });

  // 私聊兜底：任意消息（含键盘按钮文本 / 固定指令 / 联系人）自动进入对话
  // —— 对话激活时更新由 conversations 中间件拦截，本处理器只在无活跃对话时触达
  bot.on("message", async (ctx) => {
    if (ctx.chat?.type !== "private") return;
    ctx.session.tgapiFlowEntry = "auto";
    await (ctx as ConvCtx).conversation.enter(TGAPI_CONVERSATION_ID);
  });

  // v2.2.7 历史门禁按钮兜底：无活跃对话时（上一轮对话已结束）点击旧门禁消息的
  // 「授权认证」按钮 —— 已解锁 → 重发主键盘；未解锁 → 重新进入对话重走门禁。
  // 对话激活时 callback 由对话内 wait() 消费，本处理器不触发（不双响应）。
  bot.callbackQuery(TGAPI_GATE_CALLBACK, async (ctx) => {
    if (!ctx.from || ctx.from.is_bot) return;
    const lang = negotiateTgApiLang(deps.cfg, ctx.session.tgapiLang, ctx.from.language_code);
    if (ctx.chat?.type !== "private") {
      await ctx.answerCallbackQuery().catch(() => undefined);
      return;
    }
    const unlocked = await getTgApiUnlock(deps.botId, BigInt(ctx.from.id));
    await ctx.answerCallbackQuery({
      text: unlocked ? resolveTgApiTexts(deps.cfg, lang).alreadyAuthorized : undefined,
    }).catch(() => undefined);
    if (unlocked) {
      await sayText(ctx, resolveTgApiTexts(deps.cfg, lang).start, {
        parse_mode: "HTML",
        reply_markup: renderCustomKeyboardMarkup(deps.keyboard, lang),
      });
      return;
    }
    ctx.session.tgapiFlowEntry = "auto";
    await (ctx as ConvCtx).conversation.enter(TGAPI_CONVERSATION_ID);
  });

  console.log(
    `TGAPI bot #${deps.botId} custom keyboard conversation registered ` +
      `(${countCustomKeyboardStats(deps.keyboard).buttons} buttons)`,
  );
}

/** 对话主体：主键盘 → 按钮动作分发（门禁中间件步 → 功能执行） */
async function tgapiMainFlow(
  conversation: Conversation<BotContext, ConvCtx>,
  ctx: ConvCtx,
  deps: TgApiConversationDeps,
): Promise<void> {
  const { cfg, botId, keyboard } = deps;
  const gateDeps = { cfg, botId };
  const from = ctx.from;
  if (!from || from.is_bot || !ctx.chat) return;
  const chatId = ctx.chat.id;
  const userId = BigInt(from.id);

  // wait() 返回的上下文不含 session：会话语言偏好经真实会话（external）读取后参与协商
  //（会话偏好 → language_code → 英文），与机器人 i18n 中间件同一协商器。
  const langOf = async (target: {
    from?: { language_code?: string } | null;
  }): Promise<TgApiLang> => {
    const remembered = await conversation.external((outside) => outside.session.tgapiLang);
    return negotiateTgApiLang(cfg, remembered, target.from?.language_code);
  };
  let lang = await langOf(ctx);
  const sys = () => resolveTgApiSystemTexts(cfg, lang);
  const texts = () => resolveTgApiTexts(cfg, lang);

  /**
   * v4.0.6 退出判定：/start 或「取消」键盘按钮在任意等待点等价 —— 整体重置
   * （未解锁 → 回门禁；已解锁 → 回主键盘），绝不再把「取消」当验证码/手机号处理。
   */
  const isExit = (target: { msg?: { text?: string } }): boolean =>
    isRestart(target) || (target.msg?.text?.trim() ?? "") === texts().cancelLabel;

  /**
   * v4.0.6 重置门禁验证失败计数：/start 重开、「取消」、申请结束（成功/失败）
   * 都算一次全新的验证机会（连续 3 次按重置后的连续口径计）。
   * 已被风控的用户不受影响 —— clearTgApiGateFails 只删除未封禁（banned_until 为空）的
   * 累计行，风控行必须等懒判定过期或管理员解除。
   */
  const resetGateFailCount = async (): Promise<void> => {
    await conversation.external(() => clearTgApiGateBanFails(gateDeps, userId));
  };

  /** 主键盘 markup（常驻键盘；设置类确认/创建结果收尾随本键盘一并重新显示；按钮文案按当前语言渲染） */
  const mainMarkup = (): KeyboardMarkup => renderCustomKeyboardMarkup(keyboard, lang);

  /** v4.0.8 键盘按钮「发送一条消息」附加的内嵌按钮：按键盘树遍历序号取回实例菜单树中已注册的菜单 */
  const keyboardReplyButtons = collectKeyboardReplyButtons(keyboard);

  /** 键盘按钮文本 → 按钮配置（点击键盘按钮 = 发送按钮文本） */
  const buttonByText = new Map<string, CustomKeyboardButton>();
  for (const row of keyboard.root.rows) {
    for (const button of row.buttons) {
      if (button.kind === "text") buttonByText.set(button.text.trim(), button);
    }
  }

  /**
   * v4.0.6 创建流程的门禁开关（/createapi 指令与按钮同源）：
   * 指令无按钮 action，以键盘树中「创建API」按钮的门禁配置为准。
   * tgapi_relock=true 隐含需要门禁（「申请成功后需再次解锁」语义 = 每次申请前
   * 必须先过门禁，否则锁定无意义）—— 修复 relock 单开时门禁永不触发的缺陷。
   */
  const hasCreateGate = (rows: CustomKeyboardConfig["root"]["rows"]): boolean => {
    for (const row of rows) {
      for (const btn of row.buttons) {
        if (
          btn.action?.type === "tgapi_func" &&
          btn.action.tgapi_func === "create" &&
          (btn.action.tgapi_unlock === true || btn.action.tgapi_relock === true)
        ) {
          return true;
        }
        if (btn.submenu && hasCreateGate(btn.submenu.rows)) return true;
      }
    }
    return false;
  };
  const createUnlockRequired = hasCreateGate(keyboard.root.rows);

  /** 文本 → 分发动作（键盘按钮优先，其次固定指令映射） */
  const resolveAction = (
    text: string,
  ): { func: string; action?: MenuButtonAction } | null => {
    // 当前主键盘优先；子菜单按钮通过完整键盘树回查，确保嵌套层级的动作也可执行。
    const button = buttonByText.get(text) ?? findKeyboardButtonByText(keyboard, text)?.button;
    if (button?.action) {
      if (button.action.type === "tgapi_func") {
        return { func: button.action.tgapi_func ?? "start", action: button.action };
      }
      // v2.3 通用动作（与消息内嵌按钮同一 MenuButtonAction 模型）：标记 generic，
      // 由 dispatchGenericKeyboardAction 按 ReplyKeyboard 语义真实承载
      return { func: "generic", action: button.action };
    }
    const func = COMMAND_FUNC_MAP[text];
    return func ? { func } : null;
  };

  /** 发送主键盘消息（start 文案 + 常驻主键盘） */
  const sendMenu = async (target: FlowCtx): Promise<void> => {
    const sent = await sayText(target, texts().start, {
      parse_mode: "HTML",
      reply_markup: mainMarkup(),
    });
    await trackBotMessage(sent?.message_id);
  };

  /**
   * v2.3 通用键盘动作分发（与消息内嵌按钮同一 MenuButtonAction 模型；
   * ReplyKeyboard 语义差异：url/web_app/switch_inline* 经回复消息携带对应
   * InlineKeyboard 按钮真实承载，submenu/back 为整键盘替换）。
   */
  const dispatchGenericKeyboardAction = async (
    evt: FlowCtx,
    text: string,
    button: CustomKeyboardButton | null,
    action: MenuButtonAction,
    backMarkup?: KeyboardMarkup,
  ): Promise<void> => {
    const label = button?.text ?? text;
    const chatId = evt.chat?.id;
    switch (action.type) {
      case "command": {
        const target = (action.target ?? "").trim().replace(/^\//, "");
        const runner = target ? deps.registry?.runners.get(target) : undefined;
        if (runner) {
          await runner(evt as unknown as BotContext);
          return;
        }
        const warn = await sayText(evt, sharedText("kb_command_unavailable", {
            command: target || sharedText("kb_command_unspecified"),
          }));
        await trackBotMessage(warn?.message_id);
        return;
      }
      case "reply": {
        const raw = action.content?.text || action.text || "";
        // v4.0.8：按钮附加了消息内嵌按钮时，该条消息底部携带内嵌按钮（菜单实例取自实例菜单树，
        // 与内联按钮/url 动作同一规则：携带 InlineKeyboard 的消息不再附带返回键盘）
        let inlineMenu: BotContext["botMenu"];
        if (hasInlineButtons(action) && button) {
          const entry = keyboardReplyButtons.find((item) => item.button === button);
          inlineMenu = entry ? (evt as unknown as BotContext).botMenu?.at(entry.menuId) : undefined;
          if (!inlineMenu) {
            console.error(
              `[tgapi] bot #${String(botId)} 键盘按钮「${button.text}」附加的消息内嵌按钮菜单未注册（menuId=${entry?.menuId ?? "未找到"}）`,
            );
          }
        }
        const sent = await sayText(evt, renderMenuTemplate(raw, varsFromContext(evt)) || sharedText("kb_content_empty"), inlineMenu
            ? { reply_markup: inlineMenu }
            : { ...(backMarkup ? { reply_markup: backMarkup } : {}) },);
        await trackBotMessage(sent?.message_id);
        return;
      }
      case "url": {
        const url = (action.url ?? "").trim();
        if (!/^https?:\/\//.test(url) || !chatId) {
          await sayText(evt, sharedText("kb_url_invalid"));
          return;
        }
        await evt.api.sendMessage(chatId, action.text || label, {
          reply_markup: { inline_keyboard: [[{ text: label, url }]] },
        }).then((sent) => trackBotMessage(sent?.message_id));
        return;
      }
      case "web_app": {
        const url = (action.url ?? "").trim();
        if (!/^https:\/\//.test(url) || !chatId) {
          await sayText(evt, sharedText("kb_button_unavailable"));
          return;
        }
        if (evt.chat?.type === "private") {
          await evt.api.sendMessage(chatId, action.text || label, {
            reply_markup: { inline_keyboard: [[{ text: label, web_app: { url } }]] },
          }).then((sent) => trackBotMessage(sent?.message_id));
        } else {
          await evt.api.sendMessage(chatId, `${action.text || label}\n${url}`)
            .then((sent) => trackBotMessage(sent?.message_id));
        }
        return;
      }
      case "verify": {
        await startMenuVerifyFlow(evt as unknown as BotContext, action.verify ?? { method_id: "" });
        return;
      }
      case "switch_inline":
      case "switch_inline_current": {
        const query = action.switch_query ?? "";
        if (!chatId) return;
        const inlineButton =
          action.type === "switch_inline"
            ? { text: label, switch_inline_query: query }
            : { text: label, switch_inline_query_current_chat: query };
        await evt.api.sendMessage(chatId, action.text || label, {
          reply_markup: { inline_keyboard: [[inlineButton]] },
        }).then((sent) => trackBotMessage(sent?.message_id));
        return;
      }
      case "submenu": {
        if (!button?.submenu || !chatId) return;
        const submenuConfig: CustomKeyboardConfig = {
          options: keyboard.options,
          root: { rows: button.submenu.rows },
        };
        await evt.api.sendMessage(chatId, action.text || label, {
          reply_markup: renderCustomKeyboardMarkup(submenuConfig, lang),
        }).then((sent) => trackBotMessage(sent?.message_id));
        return;
      }
      case "back": {
        if (!chatId) return;
        const parentRows = findKeyboardParentRowsByText(keyboard, text);
        const parentConfig: CustomKeyboardConfig = {
          options: keyboard.options,
          root: { rows: parentRows },
        };
        await evt.api.sendMessage(chatId, action.text || label, {
          reply_markup: renderCustomKeyboardMarkup(parentConfig, lang),
        }).then((sent) => trackBotMessage(sent?.message_id));
        return;
      }
      default:
        return;
    }
  };

  /** 记录机器人最后一条消息 id（按钮「清除上一条消息」开关的删除目标） */
  const trackBotMessage = async (messageId: number | undefined): Promise<void> => {
    if (!messageId) return;
    await conversation.external((outside) => {
      outside.session.lastBotMessageId = messageId;
    });
  };

  /** 清除上一条机器人消息（按钮 clearPreviousMessage 开启时；删除失败记录日志不阻断） */
  const clearPreviousBotMessage = async (target: FlowCtx): Promise<void> => {
    const lastId = await conversation.external((outside) => outside.session.lastBotMessageId);
    if (!lastId || !target.chat?.id) return;
    const deleted = await target.api
      .deleteMessage(target.chat.id, lastId)
      .then(() => true)
      .catch((error: unknown) => {
        console.warn(`[tgapi] clearPreviousMessage deleteMessage ${lastId} failed:`, error);
        return false;
      });
    if (deleted) {
      await conversation.external((outside) => {
        outside.session.lastBotMessageId = undefined;
      });
    }
  };

  /** v4.0.9 共享文案（机器人管理「菜单和键盘」中配置的键盘提示等）：按当前语言取值，置空 = 不发送 */
  const sharedText = (key: string, vars: Record<string, unknown> = {}): string =>
    renderBotTextTemplate(resolveBotText(deps.textSource, key, lang), vars);

  /** 子菜单按钮动作的父键盘 markup（按钮位于根层时 undefined；backAfterAction 经响应消息携带） */
  const parentMarkupFor = (text: string): KeyboardMarkup | undefined => {
    const found = findKeyboardButtonByText(keyboard, text);
    if (!found || found.parentRows === keyboard.root.rows) return undefined;
    return renderCustomKeyboardMarkup(
      { options: keyboard.options, root: { rows: found.parentRows } },
      lang,
    );
  };

  /** 按按钮 action 里的槽位渲染模板消息（{{变量}} 按真实上下文解析；模板与回落都为空时不发送） */
  const replyTemplate = async (
    target: FlowCtx,
    template: MenuTgApiResponse | undefined,
    fallback: string,
    extraVars: Record<string, unknown> = {},
    markup?: KeyboardMarkup,
  ): Promise<void> => {
    const raw = slotText(template, lang) || fallback;
    if (!raw.trim()) return;
    const sent = await sayText(target, renderMenuTemplate(raw, { ...varsFromContext(target), ...extraVars }), {
      ...(markup ? { reply_markup: markup } : {}),
    });
    await trackBotMessage(sent?.message_id);
  };

  // ---------------------------------------------------------------------------
  // 门禁步（tgapi-gate.ts 通用组件的对话宿主形态 = Router locked 路由等价实现）：
  // v2.2.7 消息形态 = 固定的可配置信息内容（unlockPrompt）+ 内嵌按钮（gateButton）：
  // captcha = 点击按钮 → 输码提示（unlockCodePrompt）→ 真实外部 API 核验；
  //           直接文本仍走宽松通道核验（与内嵌按钮模式 locked 路由一致）；
  // stars = 点击按钮 → 发票 + 支付等待；未点击前其它输入重发门禁消息。
  // 配置缺失绝不放行；解锁落库回读校验通过才算解锁。
  // ---------------------------------------------------------------------------
  const gateMarkup: InlineKeyboardMarkup = {
    inline_keyboard: [[{ text: texts().gateButton, callback_data: TGAPI_GATE_CALLBACK }]],
  };

  /**
   * captcha 单次尝试：完整前置检查 + 真实外部核验 + 落库回读。
   * 返回 "done"=解锁成功 / "retry"=失败可重试（计入连续失败数）/ "banned"=本次失败触发风控。
   */
  const attemptCaptchaUnlock = async (
    evt: FlowCtx,
    code: string,
  ): Promise<"done" | "retry" | "banned"> => {
    const check = await conversation.external(() => checkTgApiGateMethod(gateDeps));
    if (check.kind === "method-missing") {
      await sayText(evt, sys().methodMissing);
      return "retry";
    }
    if (check.kind === "method-unavailable") {
      await sayText(evt, sys().methodUnavailable);
      return "retry";
    }
    if (check.kind === "method-config-invalid") {
      await sayText(evt, sys().methodConfigInvalid);
      return "retry";
    }
    const result = await conversation.external(() =>
      verifyTgApiUnlockCode(
        gateDeps,
        check.apiConfig,
        { userId, username: from.username ?? null, code },
        {
          onNetworkRetry: async () => {
            await sayText(evt, sys().networkRetry);
          },
        },
      ),
    );
    if (!result.ok) {
      if (result.networkError) {
        // 网络故障不计入用户尝试次数（外部核验语义保证未到达服务端）
        await sayText(evt, `${result.message}${result.detail ? `\n原因：${result.detail}` : ""}\n${sys().unlockNetworkRetry}`);
        return "retry";
      }
      // v4.0.6 风控硬控：核验失败计入连续失败数，3 次 → 封禁 30 分钟
      const banned = await conversation.external(() =>
        recordTgApiGateFailAndBan(gateDeps, userId, from.username ?? null),
      );
      await sayText(evt, banned ? sys().gateBanTriggered : result.message);
      return banned ? "banned" : "retry";
    }
    const persisted = await conversation.external(() =>
      persistTgApiUnlock(gateDeps, userId, from.username ?? null, "captcha"),
    );
    if (!persisted) {
      await sayText(evt, sys().unlockPersistFail);
      return "retry";
    }
    // 解锁成功：清除风控连续失败累计
    await conversation.external(() => clearTgApiGateBanFails(gateDeps, userId));
    return "done";
  };

  const runGateStep = async (entry: FlowCtx): Promise<StepResult> => {
    // 「取消」键盘按钮 = 重置：清掉残留的子流程键盘（取消按钮等），随后
    // 由调用方回到门禁消息（未解锁）或主键盘（按钮级门禁步 → showMenu）。
    // 同时重置验证失败计数（风控中的用户除外）。
    const exitGate = async (target: FlowCtx): Promise<StepResult> => {
      await resetGateFailCount();
      await sayText(target, sys().cancelled, { reply_markup: { remove_keyboard: true } });
      return "restart";
    };
    if (cfg.unlockMode === "captcha") {
      // v4.0.6 风控硬控：封禁中的用户不进入验证流程（/start 可重入；到期懒判定放行）
      const ban = await conversation.external(() => checkTgApiGateBan(gateDeps, userId));
      if (ban.banned) {
        await sayText(entry, sys().gateBanActive(ban.remainingMinutes));
        while (true) {
          const evt = await conversation.wait();
          lang = await langOf(evt);
          if (isExit(evt)) return await exitGate(evt);
          const stillBanned = await conversation.external(() => checkTgApiGateBan(gateDeps, userId));
          if (!stillBanned.banned) {
            // 封禁到期（懒判定已改写 expired）：回落正常验证流程
            break;
          }
          await sayText(evt, sys().gateBanActive(stillBanned.remainingMinutes));
        }
      }
    }
    await sayText(entry, texts().unlockPrompt, { reply_markup: gateMarkup });
    if (cfg.unlockMode === "captcha") {
      while (true) {
        const evt = await conversation.wait();
        lang = await langOf(evt);
        // 「取消」绝不当验证码核验（不消耗外部核验次数、不计风控失败）
        if (isExit(evt)) return await exitGate(evt);
        // 每次受理验证码前先过风控（封禁中不接受验证码输入）。
        // 必须在 wait() 之后：放在 wait 之前会形成「reply→continue」死循环
        // （每圈 2 次 D1 调用+1 条回复直到撞 Cloudflare subrequest 上限），
        // 表现为风控提示刷屏 + 请求超时无响应。
        const ban = await conversation.external(() => checkTgApiGateBan(gateDeps, userId));
        if (ban.banned) {
          await sayText(evt, sys().gateBanActive(ban.remainingMinutes));
          continue;
        }
        if (evt.callbackQuery?.data === TGAPI_GATE_CALLBACK) {
          await evt.answerCallbackQuery().catch(() => undefined);
          // 点击验证按钮 → 输码提示（下一条文本即验证码）
          await sayText(evt, texts().unlockCodePrompt);
          continue;
        }
        const code = evt.msg?.text?.trim() ?? "";
        if (!code) {
          // 非文本更新（联系人/图片等）：重发输码提示
          await sayText(evt, texts().unlockCodePrompt);
          continue;
        }
        // 宽松通道：任意文本直接作为解锁验证码核验（与内嵌按钮模式一致）
        const outcome = await attemptCaptchaUnlock(evt, code);
        if (outcome === "done") return "done";
        if (outcome === "banned") {
          // 触发封禁：回到 wait 等待（后续消息收到剩余时间提示，每条消息至多一条）
          continue;
        }
      }
    }
    // stars 模式：点击按钮 → 发票在对话内发送，支付回调由对话受理（pre_checkout 必须应答）
    while (true) {
      const evt = await conversation.wait();
      lang = await langOf(evt);
      if (isExit(evt)) return await exitGate(evt);
      if (evt.callbackQuery?.data !== TGAPI_GATE_CALLBACK) {
        // 未点击验证按钮：重发门禁消息（stars 解锁以按钮进入发票支付为唯一入口）
        await sayText(evt, texts().unlockPrompt, { reply_markup: gateMarkup });
        continue;
      }
      await evt.answerCallbackQuery().catch(() => undefined);
      while (true) {
        const sent = await conversation.external(() => sendTgApiStarsInvoice(gateDeps, ctx.api, chatId));
        if (sent === "not-configured") {
          // 金额未配置：绝不放行也绝不解锁（等待 /start 重入或管理员补配置）
          await sayText(ctx, sys().starsNotConfigured);
          while (true) {
            const idle = await conversation.wait();
            lang = await langOf(idle);
            if (isExit(idle)) return await exitGate(idle);
            await sayText(idle, sys().starsNotConfigured);
          }
        }
        await sayText(ctx, sys().starsInvoiceHint(String(cfg.starsAmount ?? 0)));
        while (true) {
          const pay = await conversation.wait();
          lang = await langOf(pay);
          if (pay.preCheckoutQuery) {
            if (pay.preCheckoutQuery.invoice_payload === `tgapi_unlock:${botId}`) {
              await pay.answerPreCheckoutQuery(true);
            } else {
              await pay.answerPreCheckoutQuery(false, { error_message: texts().paymentInvalid });
            }
            continue;
          }
          if (pay.message?.successful_payment) {
            const persisted = await conversation.external(() =>
              persistTgApiUnlock(gateDeps, userId, from.username ?? null, "stars"),
            );
            if (!persisted) {
              await sayText(pay, sys().unlockPersistFail);
              continue;
            }
            return "done";
          }
          if (isExit(pay)) return await exitGate(pay);
          await sayText(pay, sys().starsInvoicePending);
        }
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 创建API（v2.2.2 精简）：已创建检测 → 手机号 → 登录码 → 提交 → 结果。
  // APP 参数 = 键盘「设置Title/设置Description/设置平台」会话预配置 > 管理端默认，
  // 平台未预配置时随机选一；不再有任何可选配置收集（/skip 已移除）。
  // 门禁在动作分发层完成（按钮 tgapi_unlock 中间件步），进入本函数即已解锁。
  // ---------------------------------------------------------------------------
  const runCreateFlow = async (
    entry: FlowCtx,
    templates: { success?: MenuTgApiResponse; fail?: MenuTgApiResponse } | undefined,
    relock = false,
  ): Promise<StepResult> => {
    // v3.0.7：不再因 tgapi_bot_users 已有 API 而拦截。用户再次申请时门禁层会重新要求解锁，
    // 成功后再次回读同一个 api_id/api_hash，也算一次成功申请。

    // APP 参数：键盘预配置 > 管理端默认；平台按确定值提交（对话体内不做随机，
    //    否则 conversations 重放时平台会变，用户「设置平台」的预配置也会失效）
    const prefTitle =
      ((await conversation.external((outside) => outside.session.tgapiPrefTitle)) ?? "").trim();
    const prefDesc =
      ((await conversation.external((outside) => outside.session.tgapiPrefDesc)) ?? "").trim();
    const prefPlatform = await conversation.external((outside) => outside.session.tgapiPlatform);
    const appTitle = prefTitle || cfg.appTitle;
    const appDescription = prefDesc || cfg.appDescription;
    const platformPool = cfg.appPlatforms.length > 0 ? cfg.appPlatforms : [...TGAPI_APP_PLATFORMS];
    const chosenPlatform =
      prefPlatform && isValidTgApiPlatformValue(prefPlatform)
        ? prefPlatform
        : await conversation.external(
            () => platformPool[Math.floor(Math.random() * platformPool.length)],
          );
    const effectiveShortName = deriveTgApiShortName(appTitle, cfg.appShortName);
    console.log(
      `TGAPI bot #${botId} create flow start: user ${from.id} title="${appTitle}" ` +
        `shortname=${effectiveShortName} url=${cfg.appUrl} platform=${chosenPlatform}` +
        `${prefPlatform ? " (preset)" : " (default)"}`,
    );

    // 3. 手机号：服务端前置校验国际格式；本地失败 + API 返回 Invalid phone number 共最多 3 次
    let phone = "";
    let phoneAttempts = 0;
    let sentCodeOk: Awaited<ReturnType<typeof requestTgCodeGetRandomHashSafe>> | null = null;
    while (!phone) {
      await sayText(entry, texts().askPhone, {
        parse_mode: "HTML",
        reply_markup: requestContactKeyboard(texts().shareContactLabel, texts().cancelLabel),
      });
      let candidate: string | null = null;
      while (true) {
        const evt = await conversation.wait();
        lang = await langOf(evt);
        // 「取消」= 重置：回主键盘（runCreateFlow 的 restart 分支已置 showMenu）
        if (isExit(evt)) return "restart";
        const contactPhone = evt.msg?.contact?.phone_number ?? null;
        candidate = extractPhoneNumber(evt.msg?.text ?? "", evt.msg?.entities, contactPhone);
        if (candidate) break;
        phoneAttempts += 1;
        // v4.0.9：文案置空 = 不发送（次数照常累计）
        if (phoneAttempts >= 3) {
          const exhaustedText = renderMenuTemplate(texts().phoneFormatExhausted, {
            text: texts().invalidPhoneFormat,
          });
          if (exhaustedText.trim()) await sayText(evt, exhaustedText, { parse_mode: "HTML" });
          return "done";
        }
        if (texts().invalidPhoneFormat.trim()) {
          await sayText(evt, texts().invalidPhoneFormat, { parse_mode: "HTML" });
        }
      }
      phone = candidate;

      // 4. 发登录码：API 判定手机号无效也算一次格式错误，可重新输入（总次数 ≤3）
      const sentCode = await conversation.external(() => requestTgCodeGetRandomHashSafe(phone));
      if (!sentCode.ok) {
        const kind = classifyTgApiFlowError(sentCode.error);
        if (kind === "phone-invalid") {
          phoneAttempts += 1;
          phone = "";
          if (phoneAttempts >= 3) {
            const exhaustedText = renderMenuTemplate(texts().phoneFormatExhausted, {
              text: texts().invalidPhoneFormat,
            });
            if (exhaustedText.trim()) await sayText(ctx, exhaustedText, { parse_mode: "HTML" });
            return "done";
          }
          continue;
        }
        await sayText(ctx, kind === "busy"
            ? sys().serverBusy
            : kind === "rate-limited"
              ? sys().requestCodeRejected24h
              : sys().requestLoginCodeFail());
        await sendMenu(ctx);
        return "done";
      }
      if (sentCode.alreadyApplied) {
        const a = sentCode.alreadyApplied;
        await conversation.external(async () => {
          await saveTgApiBotUser({
            botId,
            userId,
            appPhone: a.phone,
            appId: a.apiId,
            appHash: a.apiHash,
          });
        });
        await sayText(entry, buildAlreadyAppliedHTML(a.phone, {
          appId: a.apiId,
          apiHash: a.apiHash,
          testConfiguration: { ip: "", dc: "" },
          productionConfiguration: { ip: "", dc: "" },
        }, texts().appAlreadyApplied), { parse_mode: "HTML", reply_markup: mainMarkup() });
        return "done";
      }
      // 发送成功，重置计数（后续登录码错误不属于手机号重试）
      phoneAttempts = 0;
      sentCodeOk = sentCode;
      break;
    }
    if (!sentCodeOk || !sentCodeOk.ok) return "done";
    const sentCode = sentCodeOk;
    const randomHash = sentCode.hash;
    const applyTransport = sentCode.transport;
    await sayText(ctx, texts().afterRecvdCode, {
      parse_mode: "HTML",
      // 必须是纯 ReplyKeyboardRemove：同时传 keyboard 字段会被 Telegram 按
      // ReplyKeyboardMarkup 解析，remove_keyboard 被忽略，「取消」键盘残留不消失。
      reply_markup: { remove_keyboard: true },
    });

    /**
     * 受理登录码：wait() 接任意更新（转发的服务通知可能带 caption 或媒体，
     * waitFor("message:text") 会把它们过滤掉导致对话永久挂起）。
     * 识别不出只提示重输并复用同一个 random_hash —— 重发登录码会让用户手上的码立即作废。
     */
    const waitForLoginCode = async (): Promise<
      | { kind: "code"; evt: Awaited<ReturnType<typeof conversation.wait>>; code: string }
      | { kind: "restart" }
    > => {
      while (true) {
        const evt = await conversation.wait();
        lang = await langOf(evt);
        // 「取消」= 重置（键盘已随发码移除；restart 后由主键盘消息恢复）
        if (isExit(evt)) return { kind: "restart" };
        const rawText = evt.msg?.text ?? evt.msg?.caption ?? "";
        const codeEntities = evt.msg?.entities ?? evt.msg?.caption_entities;
        const extracted = extractTgWebLoginCode(rawText, codeEntities);
        console.log(
          `TGAPI bot #${botId} conversation login code message: user ${from.id} ` +
            `forwarded=${evt.message?.forward_origin ? "yes" : "no"} ` +
            `has_text=${Boolean(rawText)} extracted=${extracted ? "yes" : "no"}`,
        );
        if (!extracted) {
          await sayText(evt, texts().invalidCode, { parse_mode: "HTML" });
          continue;
        }
        return { kind: "code", evt, code: extracted };
      }
    };
    const codeInput = await waitForLoginCode();
    if (codeInput.kind === "restart") return "restart";
    const { evt: codeEvt, code: providedCode } = codeInput;

    const progress = await sayText(codeEvt, texts().beforeSuccLogin);
    // editMessageText 只接受 inline keyboard，绝不能挂 reply keyboard（mainMarkup）：
    // 传了必然 400 "inline keyboard expected"，对话随之中断，用户停留在「正在提交」。
    // v4.0.9：进度提示文案置空时没有可编辑的进度消息，结果直接以新消息发送
    const editProgress = async (
      text: string,
      parseHtml: boolean,
    ): Promise<void> => {
      const other = {
        ...(parseHtml ? { parse_mode: "HTML" as const } : {}),
        link_preview_options: { is_disabled: true },
      };
      if (progress) await codeEvt.api.editMessageText(chatId, progress.message_id, text, other);
      else await sayText(codeEvt, text, other);
    };

    const login = await conversation.external(() =>
      loginStepGetStelCookieSafe(phone, randomHash, providedCode, applyTransport),
    );
    if (!login.ok) {
      // v3.0.7：用户侧只回固定中性文案。接口原文只进日志，不再回显。
      const kind = classifyTgApiFlowError(login.error);
      const failureText =
        kind === "busy"
          ? sys().serverBusy
          : kind === "rate-limited"
            ? sys().requestCodeRejected24h
            : texts().invalidCode;
      await editProgress(failureText, false);
      console.log(
        `TGAPI bot #${botId} conversation login rejected: user ${from.id} kind=${kind} reason=${login.error.slice(0, 120)}`,
      );
      // 键盘已随发码移除：流程结束必须恢复主键盘，否则用户被困在无键盘状态
      await sendMenu(ctx);
      return "done";
    }

    // 抓取现有 APP → 无则按确定参数创建 → 再抓取（与内嵌模式同一管道）
    const fetched = await conversation.external(() => getTgApiExistingAppSafe(login.cookie, login.transport));
    if (!fetched.ok) {
      // 抓取失败（超时/网络 = 服务器繁忙；其余 = 页面异常）
      await editProgress(fetched.busy ? sys().serverBusy : texts().erredPage, false);
      console.log(
        `TGAPI bot #${botId} conversation /apps scrape failed: user ${from.id} busy=${fetched.busy}`,
      );
      // 键盘已随发码移除：流程结束必须恢复主键盘
      await sendMenu(ctx);
      return "done";
    }
    let scraped = fetched.result;
    let activeTransport = fetched.transport;
    const existingAppHash = scraped && !scraped.ok ? scraped.appHash : "";
    // 区分「本次新建」（走 create）与「该号码已申请过」（抓取直接命中现有 APP），
    // 两种结局首行标识不同（🎉 创建成功 / ⚠️ 已申请过）
    let wasCreated = false;
    if (existingAppHash) {
      wasCreated = true;
      const created = await conversation.external(() =>
        createTgApiAppSafe({
          phone,
          stelToken: login.cookie,
          tgAppHash: existingAppHash,
          appTitle,
          appShortName: effectiveShortName,
          appUrl: cfg.appUrl,
          appPlatform: chosenPlatform,
          appDescription,
        }, activeTransport),
      );
      if (!created.ok) {
        const kind = classifyTgApiFlowError(created.error);
        await editProgress(
          kind === "busy"
            ? sys().serverBusy
            : kind === "rate-limited"
              ? sys().requestCodeRejected24h
              : texts().erredPage,
          false,
        );
        console.log(
          `TGAPI bot #${botId} conversation create failed: user ${from.id} kind=${kind} reason=${created.error.slice(0, 120)}`,
        );
        return "done";
      }
      scraped = created.result;
      activeTransport = created.transport;
    }

    if (scraped?.ok && scraped.info) {
      const info = scraped.info;
      await conversation.external(async () => {
        await saveTgApiBotUser({
          botId,
          userId,
          appPhone: phone,
          appId: info.appId,
          appHash: info.apiHash,
        });
      });
      // 申请成功后需再次解锁（按钮 tgapi_relock=true）：成功后消费解锁台账，
      // 下次申请必须重新过门禁；未开启时解锁一次永久有效（不消费）。
      const unlockConsumed = relock
        ? await conversation.external(() => consumeTgApiUnlock(botId, userId))
        : false;
      // 唯一成功消息 = 固定四行（首行按「本次新建 / 已申请过」区分）；主键盘必须
      // 随新消息发送：editMessageText 不接受 reply keyboard（400 inline keyboard
      // expected），所以删除进度消息后以新消息重发结果并挂主键盘。
      const resultHTML = wasCreated
        ? buildAppResultHTML(phone, info, texts().appResult)
        : buildAlreadyAppliedHTML(phone, info, texts().appAlreadyApplied);
      if (progress?.message_id) {
        try {
          await codeEvt.api.deleteMessage(chatId, progress.message_id);
        } catch (error) {
          console.error(
            `TGAPI bot #${botId} delete progress message failed: user ${from.id} message_id=${progress.message_id}:`,
            error,
          );
        }
      }
      await sayText(codeEvt, resultHTML, { parse_mode: "HTML", reply_markup: mainMarkup() });
      console.log(
        `TGAPI bot #${botId} conversation app credentials delivered: user ${from.id} app_id=${info.appId} was_created=${wasCreated} unlock_consumed=${unlockConsumed}`,
      );
    } else {
      // 抓取/创建失败只更新进度消息一次，避免再次发送相同失败提示。
      const failRaw = slotText(templates?.fail, lang);
      const failureText = renderMenuTemplate(failRaw || texts().erredPage, {
        ...varsFromContext(codeEvt),
        error: texts().appCreateFailed,
      });
      await editProgress(failureText, Boolean(failRaw));
      // 键盘已随发码移除：流程结束必须恢复主键盘
      await sendMenu(ctx);
    }
    return "done";
  };

  // ---------------------------------------------------------------------------
  // 主循环：主键盘 → 动作分发（门禁中间件步 → 功能执行）
  // ---------------------------------------------------------------------------
  // v2.2.6 修复：对话体内 ctx 是 conversations 插件重建的裸 Context（无 session），
  // 直接读 ctx.session 首次进入即崩（实测「部署后机器人全场景静默」第二根因）。
  // 官方规则：对话体内必须经 conversation.external((outside) => ...) 访问外层会话。
  const fromStart =
    (await conversation.external((outside) => outside.session.tgapiFlowEntry)) === "start";
  await conversation.external((outside) => {
    outside.session.tgapiFlowEntry = undefined;
  });
  let showMenu = fromStart;

  outer: while (true) {
    // v4.0.6 语义修正：删除 v2.2.7 的「入口门禁」——门禁挂载在「创建API」按钮上
    // （tgapi_unlock=true），/start 与任意消息一律先显示欢迎消息+主键盘；
    // 只有点击带门禁开关的按钮（或 /createapi 指令）且未解锁时才发门禁消息
    // （见下方「通用门禁中间件步」）。

    // —— 主键盘消息 ——
    if (showMenu) {
      await sendMenu(ctx);
      showMenu = false;
    }

    // —— 按钮动作分发循环 ——
    while (true) {
      const evt = await conversation.wait();
      lang = await langOf(evt);
      const text = (evt.msg?.text ?? "").trim();
      // 「/start」与「取消」键盘按钮等价：重置回主键盘初始状态，并重置验证失败计数
      if (isExit(evt)) {
        await resetGateFailCount();
        showMenu = true;
        continue outer;
      }

      const contact = evt.msg?.contact;
      const resolved = text ? resolveAction(text) : null;
      if (!resolved) {
        if (contact) {
          // 主菜单层收到联系人：提示从「创建 API」进入
          await sayText(evt, renderMenuTemplate(texts().contactAtMenu, varsFromContext(evt)));
          continue;
        }
        await sayText(evt, texts().unknownInputHint);
        continue;
      }

      // —— v2.3 通用动作（与消息内嵌按钮同一动作模型）：门禁前置 + ReplyKeyboard 语义承载 ——
      if (resolved.func === "generic" && resolved.action && text) {
        const genericAction = resolved.action;
        const genericButton =
          buttonByText.get(text) ??
          (findKeyboardButtonByText(keyboard, text)?.button ?? null);
        // 门禁前置：按钮勾选「门禁解锁」或键盘面板开关开启 → 未解锁先完成挑战
        if (
          genericAction.gateRequired === true ||
          (deps.feature?.gate.enabled && deps.feature.gateKeyboardRequired)
        ) {
          const featureCfg =
            deps.feature ??
            (await conversation.external(() => Promise.resolve(null))) ?? undefined;
          void featureCfg;
          const gateFeature =
            deps.feature ??
            parseBotFeatureConfigFallback();
          const unlocked = await ensureGateUnlocked(botId, gateFeature, evt as unknown as BotContext);
          if (!unlocked) continue outer;
        }
        // 按钮「清除上一条消息」：动作执行前删除上一条机器人消息
        if (genericAction.clearPreviousMessage === true) {
          await clearPreviousBotMessage(evt);
        }
        // 按钮「点击后返回上一级」（缺省开启）：reply 类响应消息携带父键盘
        const backMarkup =
          genericAction.backAfterAction !== false ? parentMarkupFor(text) : undefined;
        await dispatchGenericKeyboardAction(evt, text, genericButton, genericAction, backMarkup);
        continue outer;
      }

      // —— 通用门禁中间件步（tgapi-gate 组件）：按钮声明门禁（tgapi_unlock，或
      // tgapi_relock 隐含门禁）且未解锁 → 先过门禁；/createapi 指令与按钮同源 ——
      const unlockRequired =
        resolved.action?.tgapi_unlock === true ||
        resolved.action?.tgapi_relock === true ||
        (resolved.func === "create" && !resolved.action && createUnlockRequired);
      if (unlockRequired) {
        const unlocked = await conversation.external(async () => Boolean(await getTgApiUnlock(botId, userId)));
        if (!unlocked) {
          const gate = await runGateStep(evt);
          if (gate === "restart") {
            // 取消/重入：回欢迎消息+主键盘（与解锁状态无关）
            showMenu = true;
            continue outer;
          }
          // 门禁通过：继续执行本按钮功能（解锁一次永久有效，后续按钮不再拦截）
        }
      }

      const action = resolved.action;
      // 按钮「清除上一条消息」：动作执行前删除上一条机器人消息
      if (action?.clearPreviousMessage === true) {
        await clearPreviousBotMessage(evt);
      }
      // 按钮「点击后返回上一级」（缺省开启）：动作响应消息携带父键盘（根层按钮无父键盘）
      const backMarkup = action?.backAfterAction !== false ? parentMarkupFor(text) : undefined;
      switch (resolved.func) {
        case "start": {
          if (action?.tgapi_response) {
            await replyTemplate(evt, action.tgapi_response, "", {}, backMarkup);
          } else {
            await sendMenu(evt);
          }
          break;
        }
        case "create": {
          if (action?.tgapi_response) {
            await replyTemplate(evt, action.tgapi_response, "");
          }
          const result = await runCreateFlow(evt, {
            success: action?.tgapi_success,
            fail: action?.tgapi_fail,
          }, action?.tgapi_relock === true);
          if (result === "restart") {
            showMenu = true;
            continue outer;
          }
          // 申请结束（成功/失败）：重置验证失败计数（风控中的用户除外）
          await resetGateFailCount();
          break;
        }
        case "my": {
          // v4.0.6 回退：我的API 直接展示旧台账（不做实时登录检测）。
          // 手机号 = 申请时用户手输并通过 Telegram 校验的国际格式号码（台账
          // bot_id+user_id 维度隔离，不存在跨用户缓存）。
          const botUser = await conversation.external(async () => {
            const row = await getTgApiBotUser(botId, userId);
            return row
              ? { appPhone: row.appPhone, appId: row.appId, appHash: row.appHash }
              : null;
          });
          if (!botUser?.appId) {
            await replyTemplate(evt, action?.tgapi_fail, texts().myApiEmpty, {}, backMarkup);
            break;
          }
          await replyTemplate(
            evt,
            action?.tgapi_success,
            texts().myApiResult,
            {
              phone: botUser.appPhone ?? "-",
              api_id: botUser.appId,
              api_hash: botUser.appHash ?? "-",
            },
            backMarkup,
          );
          break;
        }
        case "platform": {
          const value = action?.tgapi_value ?? "";
          if (value && isValidTgApiPlatformValue(value)) {
            await conversation.external((outside) => {
              outside.session.tgapiPlatform = value;
            });
            const label = tgApiPlatformLabels(texts())[value] ?? value;
            await replyTemplate(evt, action?.tgapi_success, texts().platformSet, {
              platform: label,
            }, backMarkup);
            break;
          }
          // 入口按钮：切换到平台键盘（每行 2 个共 8 个平台按钮 + 返回）
          const current = await conversation.external((outside) => outside.session.tgapiPlatform);
          await sayText(evt, texts().askPlatform, {
            reply_markup: platformKeyboard(tgApiPlatformLabels(texts()), texts().backButton, current ?? undefined),
          });
          let chosen = false;
          while (!chosen) {
            const pick = await conversation.wait();
            lang = await langOf(pick);
            if (isExit(pick)) {
              showMenu = true;
              continue outer;
            }
            const pickText = (pick.msg?.text ?? "").trim().replace(/^✅\s*/, "");
            if (pickText === texts().backButton || pickText === "/setplatform") {
              await sendMenu(pick);
              chosen = true;
              break;
            }
            const matched = Object.entries(tgApiPlatformLabels(texts())).find(
              ([, label]) => label === pickText,
            );
            if (!matched) {
              await sayText(pick, texts().unknownInputHint);
              continue;
            }
            await conversation.external((outside) => {
              outside.session.tgapiPlatform = matched[0];
            });
            // 单条消息：设置确认随主键盘一并重新显示（平台键盘为 one_time，选中后关闭）
            await sayText(pick, renderMenuTemplate(texts().platformSet, {
                ...varsFromContext(pick),
                platform: matched[1],
              }), { reply_markup: mainMarkup() },);
            chosen = true;
          }
          break;
        }
        case "language": {
          const target = resolveTgApiLanguageValue(action?.tgapi_value);
          if (!target) {
            const warn = await sayText(evt, texts().languageSwitchFailed);
            await trackBotMessage(warn?.message_id);
            break;
          }
          await conversation.external((outside) => {
            outside.session.tgapiLang = target;
          });
          lang = target;
          const confirmMsg = await sayText(evt, resolveTgApiSystemTexts(cfg, target).languageHelp(target), {
            ...(backMarkup ? { reply_markup: backMarkup } : {}),
          });
          await trackBotMessage(confirmMsg?.message_id);
          break;
        }
        case "help": {
          await replyTemplate(evt, action?.tgapi_response, texts().helpText, {}, backMarkup);
          break;
        }
        case "support": {
          // v4.0.8 客服支持 / 用户反馈（工单）：发送客服支持消息 + 「提交工单」「我的工单」内嵌按钮
          //（按钮级 tgapi_response = 欢迎正文覆盖；消息标题跟随按钮名称）。对话不在此等待输入：
          // 工单内容由 registerSupportHandlers 的输入处理器承接（其注册先于对话中间件），
          // 对话停留在主循环等待下一条键盘按钮更新
          const welcomeOverride = action?.tgapi_response ? slotText(action.tgapi_response, lang) : "";
          await conversation.external((outside) =>
            openSupportMenu(
              outside as unknown as BotContext,
              // 键盘按钮触发 = 标题跟随按钮名称；/support 指令触发 = 使用文案配置的标题
              text === "/support" ? "" : text,
              welcomeOverride ? { welcome: renderMenuTemplate(welcomeOverride, varsFromContext(evt)) } : {},
            ),
          );
          break;
        }
        case "settitle": {
          if (action?.tgapi_response) {
            await replyTemplate(evt, action.tgapi_response, "");
          } else {
            await sayText(evt, renderTgApiTextTemplate(texts().askAppTitle, cfg.appTitle), { parse_mode: "HTML" },);
          }
          let settled = false;
          while (!settled) {
            const input = await conversation.waitFor("message:text");
            lang = await langOf(input);
            if (isExit(input)) {
              showMenu = true;
              continue outer;
            }
            const value = (input.msg?.text ?? "").trim();
            if (!value || value.length > 32) {
              await sayText(input, sys().titleInvalid);
              continue;
            }
            await conversation.external((outside) => {
              outside.session.tgapiPrefTitle = value;
            });
            await replyTemplate(input, action?.tgapi_success, texts().titleSet, { title: value }, backMarkup);
            settled = true;
          }
          break;
        }
        case "setdescription": {
          if (action?.tgapi_response) {
            await replyTemplate(evt, action.tgapi_response, "");
          } else {
            await sayText(evt, renderTgApiTextTemplate(texts().askAppDescription, cfg.appDescription), { parse_mode: "HTML" },);
          }
          let settled = false;
          while (!settled) {
            const input = await conversation.waitFor("message:text");
            lang = await langOf(input);
            if (isExit(input)) {
              showMenu = true;
              continue outer;
            }
            const value = (input.msg?.text ?? "").trim();
            if (!value || value.length > 200) {
              await sayText(input, sys().descriptionInvalid);
              continue;
            }
            await conversation.external((outside) => {
              outside.session.tgapiPrefDesc = value;
            });
            await replyTemplate(input, action?.tgapi_success, texts().descriptionSet, {
              description: value,
            }, backMarkup);
            settled = true;
          }
          break;
        }
        default:
          await sayText(evt, renderMenuTemplate(texts().unknownFunc, { func: resolved.func }));
      }
    }
  }
}


// ---------------------------------------------------------------------------
// 外部调用安全包装（conversation.external 内执行；错误统一转 brief 摘要）
// ---------------------------------------------------------------------------

async function requestTgCodeGetRandomHashSafe(
  phone: string,
): Promise<{ ok: true; hash: string; transport: TgApiFlowTransport; alreadyApplied?: TgapiAlreadyApplied } | { ok: false; error: string }> {
  try {
    const started = await sendTgApiLoginCode(phone);
    return {
      ok: true,
      hash: started.randomHash,
      transport: started.transport,
      ...(started.alreadyApplied ? { alreadyApplied: started.alreadyApplied } : {}),
    };
  } catch (error) {
    console.error("TGAPI conversation send_password failed:", error);
    return { ok: false, error: briefError(error) };
  }
}

async function loginStepGetStelCookieSafe(
  phone: string,
  randomHash: string,
  code: string,
  transport: TgApiFlowTransport,
): Promise<
  | { ok: true; cookie: string; transport: TgApiFlowTransport }
  | { ok: false; error: string; transport: TgApiFlowTransport }
> {
  try {
    const result = await verifyTgApiLoginCode(phone, randomHash, code, transport);
    if (!result.ok) return { ok: false, error: result.error, transport: result.transport };
    return { ok: true, cookie: result.cookie, transport: result.transport };
  } catch (error) {
    console.error(`TGAPI conversation /auth/login failed: phone=${phone.slice(0, 6)}****:`, error);
    return { ok: false, error: briefError(error), transport };
  }
}

async function getTgApiExistingAppSafe(
  cookie: string,
  transport: TgApiFlowTransport,
): Promise<
  | { ok: true; result: TgOrgScrapeResult; transport: TgApiFlowTransport }
  | { ok: false; busy: boolean }
> {
  try {
    const out = await getTgApiApp(cookie, transport);
    return { ok: true, result: out.result, transport: out.transport };
  } catch (error) {
    console.error("TGAPI conversation /apps scrape failed:", error);
    return { ok: false, busy: classifyTgApiFlowError(error) === "busy" };
  }
}

async function createTgApiAppSafe(
  input: {
    phone: string;
    stelToken: string;
    tgAppHash: string;
    appTitle: string;
    appShortName: string;
    appUrl: string;
    appPlatform: string;
    appDescription: string;
  },
  transport: TgApiFlowTransport,
): Promise<
  | { ok: true; result: TgOrgScrapeResult; transport: TgApiFlowTransport }
  | { ok: false; error: string }
> {
  try {
    const created = await createTgApiApp(input, transport);
    return { ok: true, result: created.result, transport: created.transport };
  } catch (error) {
    console.error(`TGAPI conversation /apps/create failed: title="${input.appTitle}":`, error);
    return { ok: false, error: briefError(error) };
  }
}
