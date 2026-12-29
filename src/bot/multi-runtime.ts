import { Bot } from "grammy";
import type { ChatAdministratorRights } from "grammy/types";
import { autoRetry } from "@grammyjs/auto-retry";
import { apiThrottler } from "@grammyjs/transformer-throttler";
import { telegramBotClientOptions } from "@/lib/telegram/transport";
import {
  resolveEffectiveTransport,
  resolveEffectiveTransportWithFallback,
  resolveEffectivePrivacy,
  isEdgeRuntime,
  type EffectiveTransport,
} from "@/lib/telegram/runtime-mode";
import {
  listEnabledBots,
  getBot,
  listBotCommandsByIds,
  getTgApiBotUser,
  consumeTgApiUnlock,
  type BotRow,
} from "@/database/operations";
import { collectKeyboardReplyButtons, installBotMenu, KEYBOARD_REPLY_MENU_PREFIX, parseBotMenuConfig, createMenuCommandRegistry, scopeCommandRunnerToGroup, sendMenuMessage, type BotMenuConfig, type MenuCommandRegistry, type MenuCommandRunner, type MenuNode, REPLY_MENU_PREFIX } from "@/services/bot-menu";
import {
  findKeyboardButtonByText,
  findKeyboardParentRowsByText,
  parseCustomKeyboardConfig,
  renderCustomKeyboardMarkup,
  type CustomKeyboardButton,
  type CustomKeyboardConfig,
} from "@/services/custom-keyboard";
import {
  countMenuStats,
  hasInlineButtons,
  normalizeReplyContent,
  varsFromContext,
  localizedButtonText,
} from "@/services/menu-config";
import { filterTelegramMenuCommands } from "@/services/telegram-commands";
import {
  BOT_DEFAULT_LOCALE,
  BOT_SECONDARY_LOCALE,
  LOCALE_KEY_PATTERN,
  BOT_TEXT_DEF_MAP,
  createBotTextResolver,
  negotiateBotLocale,
  parseBotTexts,
  parseBotTextsI18n,
  renderBotTextVars,
  resolveBotTexts,
  supportedBotLocales,
  type BotTextSource,
  type BotTextVars,
} from "@/services/bot-messages";
import { parseBotFeatureConfig, resolveInterfaceMode, type BotFeatureConfig } from "@/services/bot-feature-config";
import { CommandGroup } from "@grammyjs/commands";
import { codeQuestion } from "./verification-question";
import { registerAiSupport, type AiSupportConfig } from "./handlers/ai-support";
import { registerBuiltinCommandHandlers } from "./handlers/builtin-commands";
import { registerTgApiHandlers } from "./handlers/tgapi";
import { clearTgApiConversationState } from "./handlers/tgapi-conversation";
import { registerCheckinBareText } from "./handlers/checkin";
import { registerKeywordAutoReply } from "./handlers/keywords";
import { registerBadwordModeration } from "./handlers/moderation";
import { botText, replyText } from "./handlers/i18n";
import { openSupportMenu, registerSupportHandlers, resolveSupportTextsForBot, supportDepsMiddleware, SUPPORT_COMMAND_NAME, type SupportRuntimeDeps } from "./handlers/support";
import { normalizeTgApiSection, type TgApiBotConfig } from "@/services/tgapi-config";
import { buildSessionMiddleware } from "./session-storage";
import { registerChatTracking } from "./chat-tracking";
import { registerInviteLinkTracking } from "./invite-link-tracking";
import { handleChatMemberUpdate } from "./handlers/chat-member";
import { startMenuVerifyFlow } from "@/bot/handlers/menu-verify";
import { createJoinVerifyComposer } from "./composers/join-verify";
import { createGateComposer, ensureGateUnlocked } from "./composers/gate";
import { handleJoinPromptButton, handleVerificationChoice } from "./handlers/group-verification";
import { handleCodeInput } from "./handlers/code-input";
import { menuVerifyQuestion } from "./handlers/menu-verify";
import type { BotContext } from "./context";
import { config } from "@/config/settings";
import { POLLING_ALLOWED_UPDATES } from "@/lib/telegram/runtime-mode";
import {
  LONG_POLL_TIMEOUT_SECONDS,
  isPollingRestartable,
  runPollingWithAutoRestart,
} from "./polling-restart";

interface BotProfileConfig {
  my_name?: string;
  description?: string;
  short_description?: string;
  commands?: { command: string; description: string }[];
  /** 隐私模式（默认开启）：开启时指令仅标准 / 前缀 + 消息开头匹配；关闭时支持消息中任意位置与定向写法 */
  privacyMode?: boolean;
  /** 隐私模式单项配置（新）：inherit=跟随全局 / on=开启 / off=关闭；优先于旧布尔字段 */
  privacyModeSetting?: "inherit" | "on" | "off";
  /** 传输模式单项配置：inherit=跟随全局 / polling=长轮询 / webhook=Webhook */
  transportMode?: "inherit" | "polling" | "webhook";
  /** 机器人指令菜单：「⌨️ 指令菜单」弹窗勾选的指令库 id 列表（指令注册唯一来源；未勾选 = 不注册任何指令） */
  commandIds?: number[];
  /** v3.0.4 指令菜单面板「验证交互方式」开关（与消息内嵌按钮/自定义键盘面板同源语义） */
  commandInteraction?: { privateReply?: boolean; lockUser?: boolean };
  /** 菜单按钮 setChatMenuButton（真实 API 配置） */
  menuButton?: { type: "default" | "commands" | "web_app"; text?: string; url?: string };
  /** 默认管理员权限 setMyDefaultAdministratorRights（真实 API 配置；group=群组，channel=频道） */
  defaultAdminRights?: {
    group?: Record<string, boolean>;
    channel?: Record<string, boolean>;
  };
  /** grammY 插件开关（缺省 = 开启官方推荐组合） */
  plugins?: BotPluginsConfig;
  /** AI 客服配置 */
  aiSupport?: AiSupportConfig;
  /** TGAPI申请 机器人配置（v2.1.6）：启用后实例为纯私聊对话工具机器人 */
  tgapi?: TgApiBotConfig;
  /** 普通机器人 /start 欢迎消息（纯文本；空值使用内置默认消息）。 */
  welcomeText?: string;
  /** v3.0.2 文案配置中心：key → 文案文本（services/bot-messages.ts BOT_TEXT_DEFS；空串 = 不发送） */
  texts?: Record<string, string>;
  /** v4.0.9 i18n：语言 → (key → 文案)，存放英文及用户追加语言的文案（中文沿用 texts） */
  textsI18n?: unknown;
  /** v2.2.0 自定义键盘（ReplyKeyboard）：通用机器人附加到 /start 欢迎消息；TGAPI 机器人由 tgapi.customKeyboard 承载（互斥切换见 services/custom-keyboard.ts） */
  customKeyboard?: unknown;
}

export interface BotPluginsConfig {
  autoRetry?: boolean;
  throttler?: boolean;
  /** 会话存储单项覆盖：inherit / memory / sqlite / d1 / r2 */
  sessionStorage?: string;
}

export function parseBotPrivacyMode(profile: BotProfileConfig): boolean {
  return profile.privacyMode !== false;
}

/**
 * v3.0.3 菜单消息正文机器人变量预渲染：
 * 菜单 content（text/caption/items[].caption）支持 {{bot_name}}/{{bot_username}}，
 * 在菜单安装前按机器人信息一次性替换（运行时各发送点零成本）。
 */
function renderMenuConfigBotVars(config: BotMenuConfig, vars: BotTextVars): BotMenuConfig {
  const render = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : renderBotTextVars(value, vars);
  const content = config.content;
  const renderedContent = {
    ...content,
    text: render(content.text) ?? "",
    items: Array.isArray(content.items)
      ? content.items.map((item) =>
          item.caption === undefined ? item : { ...item, caption: render(item.caption) ?? "" },
        )
      : content.items,
  };
  return { ...config, content: renderedContent };
}

interface MenuBotInstance {
  bot: Bot<BotContext>;
  running: boolean;
  /** 生效传输模式：polling=本进程轮询；webhook=Telegram 主动回调（本进程不轮询） */
  mode: EffectiveTransport;
  /**
   * 验证/指令能力是否已注册（registerBotCapabilities）。
   * createMenuBot 只装配菜单插件与聊天登记；验证 handler、指令、验证码输入通道
   * 都在 registerBotCapabilities 里。polling 路径历来会注册，但 webhook 分支与
   * acquireMenuBot 兑底实例此前漏注册 → webhook 收到的加群申请/指令全部静默落空
   * （2026-11-03 webhook 全链路实测抓到）。所有入 registry 的实例必须为 true。
   */
  capabilitiesReady: boolean;
  /**
   * 传输层部署结果（真实结果，非预期值）：webhook 模式 = setWebhook 注册结果；
   * polling 模式 = 轮询启动确认（onStart 成功置 ok）。
   * 此前该结果只进 console 日志，管理后台完全看不到部署成败 ——
   * TGAPI 申请机器人保存后部署失败（如 Webhook Base URL 未配置）用户毫无感知。
   */
  transportState: { ok: boolean; error?: string; url?: string } | null;
  /** polling 模式：getMe 成功、轮询确认运行的 Telegram 侧确认信号 */
  started: boolean;
  /** polling 模式最近一次轮询致命错误消息（onError 记录，绝不静默） */
  startError: string | null;
  /**
   * 菜单「执行指令」按钮注册表（v2.1.10）：createMenuBot 创建并注入菜单插件，
   * registerBotCapabilities 在能力注册阶段按「⌨️ 指令菜单」弹窗勾选填充
   * （bots.config.commandIds；未勾选 = 空，运行时不自行补注册）。
   */
  menuCommands: MenuCommandRegistry;
}

type MenuBotRegistry = Map<number, MenuBotInstance>;

const globalForBots = globalThis as unknown as {
  tguardMenuBots?: MenuBotRegistry;
  tguardMenuBotTokens?: Set<string>;
};

function registry(): MenuBotRegistry {
  if (!globalForBots.tguardMenuBots) {
    globalForBots.tguardMenuBots = new Map();
  }
  return globalForBots.tguardMenuBots;
}

function runningTokens(): Set<string> {
  if (!globalForBots.tguardMenuBotTokens) {
    globalForBots.tguardMenuBotTokens = new Set();
  }
  return globalForBots.tguardMenuBotTokens;
}

export interface MenuBotDeployState {
  /** 本进程 registry 中是否存在该机器人实例 */
  present: boolean;
  /** 轮询循环是否在运行（webhook 模式恒 false —— 本进程不轮询） */
  running: boolean;
  mode: EffectiveTransport | null;
  /** polling 模式：Telegram 侧确认启动成功（getMe 已过） */
  started: boolean;
  /** 传输层部署结果：true/false = 已确认成败；null = 尚未返回 */
  transportOk: boolean | null;
  transportError: string | null;
  /** webhook 注册成功的回调地址 / polling 启动成功的 @用户名 */
  transportUrl: string | null;
  /** polling 最近一次轮询致命错误消息 */
  startError: string | null;
}

/**
 * v2.2.5：本进程运行实例清单（系统设置「Bot 状态」真实检测用 —— registry 即权威）。
 * 返回 present（registry 存在的实例，含 webhook 模式实例）与 running（轮询中实例）两组 id。
 * Edge 环境 isolate 不共享内存，结果仅代表当前 isolate（与部署状态探测同口径）。
 */
export function listMenuBotInstances(): { presentIds: number[]; runningIds: number[] } {
  const presentIds: number[] = [];
  const runningIds: number[] = [];
  for (const [id, instance] of registry().entries()) {
    presentIds.push(id);
    if (instance.running) runningIds.push(id);
  }
  return { presentIds, runningIds };
}

/**
 * 读取机器人的真实部署状态（本进程 registry 权威值）。
 * 注意：Edge 环境 isolate 不共享内存，跨请求渲染的页面请用 Telegram 侧
 * getWebhookInfo（webhook 模式）或本接口（polling 模式，同进程内权威）。
 */
export function getMenuBotDeployState(botId: bigint): MenuBotDeployState {
  const instance = registry().get(Number(botId));
  if (!instance) {
    return {
      present: false,
      running: false,
      mode: null,
      started: false,
      transportOk: null,
      transportError: null,
      transportUrl: null,
      startError: null,
    };
  }
  return {
    present: true,
    running: instance.running,
    mode: instance.mode,
    started: instance.started,
    transportOk: instance.transportState ? instance.transportState.ok : null,
    transportError: instance.transportState?.error ?? null,
    transportUrl: instance.transportState?.url ?? null,
    startError: instance.startError,
  };
}

/**
 * 有界等待轮询部署确认：polling 模式下 startMenuBot 返回时 getMe 尚未完成，
 * 轮询等待 started=true（成功）或 running=false（失败退出）。
 * webhook 模式结果在 startMenuBot 返回时已定（setWebhook 同步 await），无需等待。
 * 实例消失（停用/被移除）立即返回，由调用方按未部署报告。
 */
export async function waitForMenuBotDeployConfirmation(botId: bigint, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const instance = registry().get(Number(botId));
    if (!instance) return;
    if (instance.mode !== "polling") return;
    if (instance.started || !instance.running) return;
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export function parseBotProfile(raw: string): BotProfileConfig {
  try {
    const parsed = JSON.parse(raw) as BotProfileConfig;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

/** Bot API ChatAdministratorRights 全字段（setMyDefaultAdministratorRights 要求完整对象） */
const ADMIN_RIGHT_KEYS = [
  "is_anonymous",
  "can_manage_chat",
  "can_change_info",
  "can_delete_messages",
  "can_invite_users",
  "can_restrict_members",
  "can_pin_messages",
  "can_manage_video_chats",
  "can_promote_members",
  "can_post_messages",
  "can_edit_messages",
  "can_manage_topics",
  "can_post_stories",
  "can_edit_stories",
  "can_delete_stories",
] as const;

function buildAdminRights(flags: Record<string, boolean>): ChatAdministratorRights {
  const rights: Record<string, boolean> = {};
  for (const key of ADMIN_RIGHT_KEYS) {
    rights[key] = flags[key] === true;
  }
  return rights as unknown as ChatAdministratorRights;
}

async function applyMenuButton(bot: Bot<BotContext>, menuButton: NonNullable<BotProfileConfig["menuButton"]>): Promise<void> {
  const type = menuButton.type;
  if (type === "web_app") {
    const url = menuButton.url?.trim();
    if (!url) return;
    await bot.api.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: menuButton.text?.trim() || BOT_TEXT_DEF_MAP.kb_menu_button_default.defaultValue,
        web_app: { url },
      },
    });
    return;
  }
  if (type === "commands") {
    await bot.api.setChatMenuButton({ menu_button: { type: "commands" } });
    return;
  }
  await bot.api.setChatMenuButton({ menu_button: { type: "default" } });
}

export async function applyBotProfile(bot: Bot<BotContext>, profile: BotProfileConfig): Promise<void> {
  if (profile.my_name?.trim()) {
    await bot.api
      .setMyName(profile.my_name.trim())
      .catch((error: unknown) => console.error("[bot] setMyName 失败:", error));
  }
  if (profile.description?.trim()) {
    await bot.api
      .setMyDescription(profile.description.trim())
      .catch((error: unknown) => console.error("[bot] setMyDescription 失败:", error));
  }
  if (profile.short_description?.trim()) {
    await bot.api
      .setMyShortDescription(profile.short_description.trim())
      .catch((error: unknown) => console.error("[bot] setMyShortDescription 失败:", error));
  }
  if (Array.isArray(profile.commands) && profile.commands.length > 0) {
    const commands = profile.commands
      .filter((item) => item.command?.trim() && item.description?.trim())
      .map((item) => ({ command: item.command.trim(), description: item.description.trim() }));
    if (commands.length > 0) {
      await bot.api
        .setMyCommands(commands)
        .catch((error: unknown) => console.error("[bot] setMyCommands 失败:", error));
    }
  }
  // v1.1.0：菜单按钮 setChatMenuButton（default/commands/web_app Mini App）
  if (profile.menuButton?.type) {
    await applyMenuButton(bot, profile.menuButton).catch((error) => {
      console.warn("setChatMenuButton failed:", error);
    });
  }
  // v1.1.0：默认管理员权限 setMyDefaultAdministratorRights（群组/频道）
  const rights = profile.defaultAdminRights;
  if (rights?.group) {
    await bot.api
      .setMyDefaultAdministratorRights({ rights: buildAdminRights(rights.group), for_channels: false })
      .catch((error) => console.warn("setMyDefaultAdministratorRights(group) failed:", error));
  }
  if (rights?.channel) {
    await bot.api
      .setMyDefaultAdministratorRights({ rights: buildAdminRights(rights.channel), for_channels: true })
      .catch((error) => console.warn("setMyDefaultAdministratorRights(channel) failed:", error));
  }
}

async function createMenuBot(row: BotRow, menuConfig: BotMenuConfig, mode: EffectiveTransport): Promise<MenuBotInstance> {
  const bot: Bot<BotContext> = new Bot(row.token, telegramBotClientOptions());
  // grammY 官方插件 + 会话外部存储（单项配置覆盖全局）
  const profile = parseBotProfile(row.config);
  const plugins = profile.plugins ?? {};
  if (plugins.autoRetry !== false) {
    bot.api.config.use(autoRetry({ maxRetryAttempts: 2, maxDelaySeconds: 5 }));
  }
  if (plugins.throttler !== false) {
    bot.api.config.use(apiThrottler());
  }
  const { middleware: sessionMiddleware } = await buildSessionMiddleware(
    plugins.sessionStorage,
    `bot:${row.id}`,
  );
  bot.use(sessionMiddleware);
  // 真实群组自动登记（v1.1.1）：被拉进群/收到群事件即登记 chat_id / 群名，
  // 管理后台「同步真实群组」与机器人测试页才能看到机器人真实所在的群组
  registerChatTracking(bot, row.token);
  // v2.1.2 邀请链接台账：任何路径 createChatInviteLink 成功后统一落库（群组管理可查看/撤销）
  registerInviteLinkTracking(bot, row.token);
  // v4.0.9 i18n：语言协商 + ctx.t —— 会话中间件之后、全部处理器（含菜单插件/客服支持）之前注入，
  // 协商顺序与 @grammyjs/i18n 默认协商器一致：会话已选语言 → from.language_code（仅命中已配置语言，
  // 英文始终可用）→ 默认语言。TGAPI 申请机器人沿用既有「非中文用户一律英文」；其他机器人默认中文。
  const textSource: BotTextSource = {
    texts: parseBotTexts(profile.texts),
    textsI18n: parseBotTextsI18n(profile.textsI18n),
  };
  const tgapiTextsRaw = normalizeTgApiSection(profile.tgapi).texts as Record<string, unknown> | undefined;
  const botLocales = [
    ...supportedBotLocales(textSource),
    ...Object.keys(tgapiTextsRaw ?? {}).filter((lang) => LOCALE_KEY_PATTERN.test(lang)),
  ];
  const i18nBotVars = { botName: row.name, botUsername: row.username ?? null };
  bot.use(async (ctx, next) => {
    ctx.locale = negotiateBotLocale({
      remembered: ctx.session?.tgapiLang,
      languageCode: ctx.from?.language_code,
      supported: botLocales,
      nonZhDefault: profile.tgapi?.enabled ? BOT_SECONDARY_LOCALE : BOT_DEFAULT_LOCALE,
    });
    const locale = ctx.locale;
    ctx.t = createBotTextResolver(textSource, locale, {
      ...varsFromContext(ctx),
      bot_name: i18nBotVars.botName.trim() || "TGuard",
      bot_username: i18nBotVars.botUsername ? `@${i18nBotVars.botUsername}` : "",
    });
    await next();
  });
  // v2.1.16 TGAPI 机器人菜单按钮过期拦截（需求4：旧消息内嵌按钮过时失效）：
  // /start 每次发新初始消息并移除旧键盘（台账记录最新菜单消息 id）；超 Telegram 48h
  // 编辑窗口无法移除的旧消息按钮，点击时按台账比对 message_id 提示已过期并引导重新 /start。
  // 必须装在菜单插件之前：菜单按钮 callback_data 以菜单 id（tg: 前缀）+ "/" 分段，
  // 授权认证/动态功能按钮等自有 callback 不含 "/" 不会被误拦。
  if (profile.tgapi?.enabled) {
    const guardedBotId = row.id;
    bot.use(async (ctx, next) => {
      const data = ctx.callbackQuery?.data ?? "";
      // v4.0.8：「发送一条消息」附加的内嵌按钮（回复消息上的按钮）不属于初始消息菜单，
      // 不参与 menuMessageId 过期比对
      const isReplyMenuCallback =
        data.startsWith(REPLY_MENU_PREFIX) || data.startsWith(KEYBOARD_REPLY_MENU_PREFIX);
      if (data.startsWith("tg:") && !isReplyMenuCallback && data.includes("/") && ctx.from) {
        const messageId = ctx.callbackQuery?.message?.message_id;
        const botUser = await getTgApiBotUser(guardedBotId, BigInt(ctx.from.id));
        if (botUser?.menuMessageId && messageId && botUser.menuMessageId !== messageId) {
          const outdated = botText(ctx, "kb_menu_outdated");
          await ctx.answerCallbackQuery(outdated.trim() ? { text: outdated, show_alert: true } : {});
          return;
        }
      }
      await next();
    });
  }
  // v4.0.8 自定义键盘（通用机器人 = bots.config.customKeyboard；TGAPI 申请机器人 = tgapi.customKeyboard）：
  // 客服支持流程结束后恢复原键盘；其中「发送一条消息」附加的内嵌按钮随菜单树一并注册
  const supportKeyboard =
    parseCustomKeyboardConfig(profile.customKeyboard) ??
    (profile.tgapi?.enabled ? normalizeTgApiSection(profile.tgapi).customKeyboard : null);
  // v4.0.8 客服支持 / 用户反馈运行时依赖（文案解析 / 恢复键盘 / 机器人用户名）：
  // 必须先于菜单插件注入 —— 菜单插件的「客服支持」按钮动作在后续中间件之前执行
  const supportDeps: SupportRuntimeDeps = {
    botId: row.id,
    resolveTexts: (ctx) => resolveSupportTextsForBot(profile, (ctx as BotContext).locale ?? "zh"),
    restoreMarkup: (ctx) =>
      supportKeyboard
        ? renderCustomKeyboardMarkup(supportKeyboard, (ctx as BotContext).locale)
        : { remove_keyboard: true },
    botUsername: row.username ?? null,
    tgapiEnabled: profile.tgapi?.enabled === true,
    botName: row.name,
  };
  bot.use(supportDepsMiddleware(supportDeps));
  // 官方 @grammyjs/menu 菜单插件（v1.1.1）：回调路由/子菜单导航/过期恢复全由插件处理
  // v2.1.10：同实例创建「执行指令」按钮注册表（能力注册阶段按指令菜单弹窗勾选填充）
  const menuCommands = createMenuCommandRegistry();
  // v2.3 内嵌按钮面板门禁开关：面板开启时全部功能型按钮点击先解锁（导航/原生按钮除外）
  const menuFeature = parseBotFeatureConfig(row.config, false);
  // v3.0.3：菜单消息正文支持 {{bot_name}}/{{bot_username}} 变量 —— 安装菜单前按
  // 机器人信息一次性预渲染（菜单正文为静态配置，运行时逐条替换纯属浪费）。
  const renderedMenuConfig = renderMenuConfigBotVars(menuConfig, {
    botName: row.name,
    botUsername: row.username ?? null,
  });
  // v4.0.8 自定义键盘按钮「发送一条消息」附加的内嵌按钮：键盘按钮点击发送消息时经
  // reply_markup 携带，其按钮回调由官方菜单插件路由
  const keyboardReplyNodes = collectKeyboardReplyButtons(supportKeyboard).map(
    (entry) => entry.button.action?.inlineButtons as MenuNode,
  );
  const instanceMenu = installBotMenu(bot, renderedMenuConfig, menuCommands, {
    botId: row.id,
    panelRequired: menuFeature.gateMenuRequired === true,
  }, keyboardReplyNodes);
  // v2.1.12 菜单「外部验证 API」按钮：验证码回复通道（force-reply StatelessQuestion）。
  // 必须装在会话中间件之后（handler 读写 ctx.session.menuVerify）；与群组验证
  // codeQuestion（tgcode）并列独立问题，按消息内嵌 id 精确路由互不串扰。
  bot.use(menuVerifyQuestion.middleware());
  // 实例菜单注入（ctx.botMenu）：官方插件约束 Menu 实例只能发给安装它的 bot，
  // cmdStart/cmdMenu 优先用本实例菜单，避免误发主 bot 的全局 mainMenu 而抛
  // "Cannot send menu"（轮询/Webhook 下菜单 bot 私聊 /start 均命中）
  bot.use(async (ctx, next) => {
    ctx.botMenu = instanceMenu;
    await next();
  });
  // v4.0.8 客服支持 / 用户反馈（工单）：回调与输入处理器必须在全部能力处理器之前注册
  //（指令 / 自定义键盘 / TGAPI 对话流程会消费私聊消息，等待工单内容时须由本处理器优先受理）
  registerSupportHandlers(bot, supportDeps);
  bot.catch((error) => {
    console.error(`Menu bot #${row.id} update error:`, error.error);
    // v4.0.6 Bad replay 自愈：部署新代码后，D1 中持久化的旧对话状态与新代码
    // 控制流不匹配 → conversations 重放抛 "Bad replay, expected op 'external'"
    // → 更新处理中断，用户发任何消息都无回复。此处清除损坏状态并提示重新 /start。
    const rawError = (error as { error?: unknown }).error;
    const rawMessage = rawError instanceof Error ? rawError.message : String(rawError ?? "");
    if (/Bad replay/i.test(rawMessage)) {
      const chatId = (error as { ctx?: { chat?: { id?: number } } }).ctx?.chat?.id;
      if (chatId !== undefined) {
        void clearTgApiConversationState(BigInt(row.id), chatId)
          .catch((cleanupError: unknown) => {
            console.error(`Menu bot #${row.id} Bad replay 状态清理失败 (chat ${chatId}):`, cleanupError);
          });
        const resetNotice = error.ctx ? botText(error.ctx, "kb_conversation_reset") : "";
        void (resetNotice.trim() ? error.ctx?.reply(resetNotice) : Promise.resolve())
          .catch((replyError: unknown) => {
            console.error(`Menu bot #${row.id} Bad replay 提示发送失败 (chat ${chatId}):`, replyError);
          });
      }
    }
  });
  return {
    bot,
    running: false,
    mode,
    capabilitiesReady: false,
    transportState: null,
    started: false,
    startError: null,
    menuCommands,
  };
}

/**
 * 为机器人实例注册验证与指令能力（真实生效）：
 * - stateless-question 中间件：加群验证码的隐私模式兼容输入通道
 * - 内置/自定义指令：仅注册「⌨️ 指令菜单」弹窗勾选的指令库条目（bots.config.commandIds；
 *   未勾选 = 不注册任何指令，运行时绝不按指令库启用状态自行补注册）
 * - 自定义指令：按隐私模式开关选择严格/宽松匹配策略（@grammyjs/commands）
 *
 * v1.1.1 性能修复：本函数只做中间件注册 + 库读取（毫秒级），不再同步等待
 * setMyCommands 网络调用；返回后台同步任务，由 startMenuBot 并行调度。
 */
async function registerBotCapabilities(
  bot: Bot<BotContext>,
  profile: BotProfileConfig,
  effectivePrivacy: boolean,
  botId?: bigint,
  menuCommands?: MenuCommandRegistry,
  menuConfig?: BotMenuConfig,
  feature?: BotFeatureConfig,
): Promise<() => Promise<void>> {
  const privacyMode = effectivePrivacy;

  // v2.3 界面模式互斥（唯一判定源 resolveInterfaceMode）：
  // keyboard = 自定义键盘生效（ctx.customKeyboard 注入 + 按钮响应注册，内嵌菜单不渲染）；
  // inline   = 内嵌按钮菜单生效（不注入键盘）；
  // 未配置   = 旧语义推断（键盘非空 = 键盘模式），升级不静默改变行为
  const featureMode = feature
    ? resolveInterfaceMode(feature)
    : parseCustomKeyboardConfig(profile.customKeyboard)
      ? "keyboard"
      : "inline";

  // 界面模式标记注入：cmdStart 据此决定欢迎消息形态（键盘模式不发内嵌菜单；
  // 面板全关 = 纯文本欢迎，不发菜单也不发键盘）
  const menuEffective = feature ? feature.menu.enabled : true;
  const keyboardEffective = feature ? feature.keyboard.enabled && featureMode === "keyboard" : featureMode === "keyboard";
  bot.use(async (ctx, next) => {
    ctx.interfaceKeyboardMode = keyboardEffective;
    ctx.interfaceMenuEnabled = menuEffective;
    // /start 欢迎消息由机器人管理「功能配置」维护；空值继续使用默认文案。
    ctx.startWelcomeText = typeof profile.welcomeText === "string" ? profile.welcomeText : undefined;
    // v3.0.2 文案配置中心：bots.config.texts 与默认值合并注入（handler 统一取 ctx.botTexts）
    ctx.botTexts = resolveBotTexts(profile.texts);
    ctx.botTextsI18n = parseBotTextsI18n(profile.textsI18n);
    // v3.0.6 群管家套件：注入机器人行 id 与功能面板配置，供群管家指令运行时门禁
    // （签到积分/关键词/违规词指令读 ctx.botId 落库、读 ctx.botFeature 判面板开关）
    ctx.botId = botId;
    ctx.botFeature = feature;
    await next();
  });

  // v2.3 指令菜单门禁：面板开关开启 → 未解锁用户使用任何指令前先完成门禁解锁
  if (feature?.gate.enabled && feature.gateCommandsRequired) {
    bot.on("message:text", async (ctx, next) => {
      const text = ctx.msg?.text ?? "";
      if (!text.startsWith("/")) {
        await next();
        return;
      }
      const ok = await ensureGateUnlocked(BigInt(botId ?? 0), feature, ctx);
      if (!ok) return;
      await next();
    });
  }

  // 自定义键盘（ReplyKeyboard）：仅面板开关开启时注入（功能开关显式控制；旧数据按
  // 键盘有无推断为开）。按钮点击=发送文本，按配置真实响应；
  // TGAPI 申请机器人不在此处理（互斥的对话流程由 tgapi.customKeyboard 驱动）
  const instanceKeyboard =
    feature?.keyboard.enabled === false
      ? null
      : parseCustomKeyboardConfig(profile.customKeyboard);
  if (instanceKeyboard) {
    // v4.0.9 i18n：键盘按钮文案按语言渲染（按语言缓存，同一语言只构建一次）
    const keyboardMarkups = new Map<string, ReturnType<typeof renderCustomKeyboardMarkup>>();
    // v4.0.8 键盘按钮「发送一条消息」附加的内嵌按钮：按键盘树遍历序号取回实例菜单树中
    // 已注册的菜单（createMenuBot 以同一遍历顺序注册，菜单 id = KEYBOARD_REPLY_MENU_PREFIX + 序号）
    const keyboardReplyButtons = collectKeyboardReplyButtons(instanceKeyboard);
    bot.use(async (ctx, next) => {
      let markup = keyboardMarkups.get(ctx.locale ?? "zh");
      if (!markup) {
        markup = renderCustomKeyboardMarkup(instanceKeyboard, ctx.locale);
        keyboardMarkups.set(ctx.locale ?? "zh", markup);
      }
      ctx.customKeyboard = markup;
      await next();
    });
    bot.on("message:text", async (ctx, next) => {
      // v2.3 键盘树寻址：先根层（当前激活键盘），再递归子菜单键盘 —— 覆盖
      // 「进入子菜单（整键盘替换）」后的按钮点击与「返回上一级」
      const text = (ctx.msg?.text ?? "").trim();
      const found = findKeyboardButtonByText(instanceKeyboard, text);
      const button = found?.button;
      if (!button || button.kind !== "text") {
        await next();
        return;
      }
      const action = button.action;
      // 门禁前置验证：按钮勾选「首次对话解锁门禁」/「申请成功后需再次解锁」
      // 或键盘面板门禁开关开启 → 未解锁用户先完成解锁挑战，通过后重新点击执行原动作
      if (
        action?.gateRequired === true ||
        action?.tgapi_unlock === true ||
        action?.tgapi_relock === true ||
        (feature?.gate.enabled && feature.gateKeyboardRequired)
      ) {
        const gateFeature =
          feature ??
          parseBotFeatureConfig(JSON.stringify(profile), false);
        const unlocked = await ensureGateUnlocked(BigInt(botId ?? 0), gateFeature, ctx);
        if (!unlocked) return;
      }
      const runKeyboardAction = async (): Promise<void> => {
      if (action?.type === "command") {
        const target = (action.target ?? "").trim().replace(/^\//, "");
        const runner = target ? menuCommands?.runners.get(target) : undefined;
        if (runner) {
          await runner(ctx);
          return;
        }
        await replyText(ctx, "kb_command_unavailable", { command: target || botText(ctx, "kb_command_unspecified") });
        return;
      }
      if (action?.type === "reply" && ctx.chat) {
        let replyMarkup: BotContext["botMenu"];
        if (hasInlineButtons(action)) {
          const entry = keyboardReplyButtons.find((item) => item.button === button);
          replyMarkup = entry ? (ctx as BotContext).botMenu?.at(entry.menuId) : undefined;
          if (!replyMarkup) {
            console.error(
              `[keyboard] bot #${String(botId)} 按钮「${button.text}」附加的消息内嵌按钮菜单未注册（menuId=${entry?.menuId ?? "未找到"}）`,
            );
          }
        }
        await sendMenuMessage(ctx.api, ctx.chat.id, normalizeReplyContent(action), replyMarkup ? { replyMarkup } : {});
        return;
      }
      // 打开链接：回复携带 InlineKeyboard URL 按钮（ReplyKeyboard 按钮不支持原生 URL）
      if (action?.type === "url" && ctx.chat) {
        const url = (action.url ?? "").trim();
        if (!/^https?:\/\//.test(url)) {
          await replyText(ctx, "kb_url_invalid");
          return;
        }
        const openLabel = localizedButtonText(ctx.locale, button);
        await ctx.api.sendMessage(ctx.chat.id, action.text || openLabel, {
          reply_markup: { inline_keyboard: [[{ text: openLabel, url }]] },
        });
        return;
      }
      // 打开 WebApp：回复携带 InlineKeyboard web_app 按钮（仅私聊可用；群聊回落为链接消息）
      if (action?.type === "web_app" && ctx.chat) {
        const url = (action.url ?? "").trim();
        if (!/^https:\/\//.test(url)) {
          await replyText(ctx, "kb_button_unavailable");
          return;
        }
        if (ctx.chat.type === "private") {
          await ctx.api.sendMessage(ctx.chat.id, action.text || button.text, {
            reply_markup: { inline_keyboard: [[{ text: button.text, web_app: { url } }]] },
          });
        } else {
          await ctx.api.sendMessage(ctx.chat.id, `${action.text || button.text}\n${url}`);
        }
        return;
      }
      // 外部验证 API：与内嵌按钮同一验证流程（真实外部 API 核验，失败 3 次拒绝）
      if (action?.type === "verify" && ctx.chat) {
        await startMenuVerifyFlow(ctx, action.verify ?? { method_id: "" });
        return;
      }
      // 切换内联查询 / 当前聊天预填：回复携带对应 InlineKeyboard 按钮（Telegram 原生行为）
      if (
        (action?.type === "switch_inline" || action?.type === "switch_inline_current") &&
        ctx.chat
      ) {
        const query = action.switch_query ?? "";
        const inlineButton =
          action.type === "switch_inline"
            ? { text: button.text, switch_inline_query: query }
            : { text: button.text, switch_inline_query_current_chat: query };
        await ctx.api.sendMessage(ctx.chat.id, action.text || button.text, {
          reply_markup: { inline_keyboard: [[inlineButton]] },
        });
        return;
      }
      // 进入子菜单：发送子菜单键盘替换当前键盘（ReplyKeyboard 真实语义）
      if (action?.type === "submenu" && button.submenu && ctx.chat) {
        const submenuConfig: CustomKeyboardConfig = {
          options: instanceKeyboard.options,
          root: { rows: button.submenu.rows },
        };
        await ctx.api.sendMessage(ctx.chat.id, action.text || localizedButtonText(ctx.locale, button), {
          reply_markup: renderCustomKeyboardMarkup(submenuConfig, ctx.locale),
        });
        return;
      }
      // 返回上一级：发送包含该返回按钮的键盘的上一级键盘
      if (action?.type === "back" && ctx.chat) {
        const parentRows = findKeyboardParentRowsByText(instanceKeyboard, button.text);
        const parentConfig: CustomKeyboardConfig = {
          options: instanceKeyboard.options,
          root: { rows: parentRows },
        };
        await ctx.api.sendMessage(ctx.chat.id, action.text || localizedButtonText(ctx.locale, button), {
          reply_markup: renderCustomKeyboardMarkup(parentConfig, ctx.locale),
        });
        return;
      }
      // 无动作配置（kind=text 且未绑定行为）：点击仅作为普通文本放行
      await next();
      };
      await runKeyboardAction();
      if (action?.tgapi_relock === true && ctx.from) {
        const consumed = await consumeTgApiUnlock(BigInt(botId ?? 0), BigInt(ctx.from.id));
        if (!consumed) {
          console.warn(`[gate] bot #${botId} relock consumption found no active unlock for user ${ctx.from.id}`);
        }
      }
    });
  }

  // v2.1.6 TGAPI申请 机器人：启用 tgapi 配置后，实例切换为纯私聊对话工具机器人
  //（解锁门禁 + 手机号 → Telegram 登录码 → my.telegram.org
  // 抓取/创建 APP）。不注册群验证/指令库/AI 客服能力（私聊文本全部被对话流消费，
  // 群验证 handler 对该类型机器人无意义且可能干扰）。
  // v2.1.7：传入前先 normalize（parseBotProfile 是裸 JSON.parse，这里补齐缺省字段
  // 默认值，保证运行实例与管理后台读到同一份配置语义）。
  // v2.1.10：传入菜单配置与指令注册表 —— 按钮驱动新流程（欢迎+授权认证按钮→
  // 输码→成功+菜单键盘）+ 菜单「执行指令」按钮与自定义指令同源。
  // 通用 tggate 仅服务菜单按钮的功能门禁（TGAPI 自定义键盘也可使用）；它与
  // TGAPI 解锁 tgapi-unlock / tgapi_unlocks、看门狗加群 code-input 是三套独立状态。
  bot.use(createGateComposer(botId ?? BigInt(0)));

  if (profile.tgapi?.enabled) {
    const resolvedBotId = botId ?? BigInt(0);
    return await registerTgApiHandlers(
      bot,
      normalizeTgApiSection(profile.tgapi),
      resolvedBotId,
      {
        menuConfig: menuConfig ?? parseBotMenuConfig(undefined),
        registry: menuCommands ?? createMenuCommandRegistry(),
        // 「⌨️ 指令菜单」弹窗勾选（bots.config.commandIds）：TGAPI 实例据此注册指令，
        // 弹窗保存后经 restartMenuBot 热更新生效；运行时绝不按指令库自行补注册
        commandIds: Array.isArray(profile.commandIds) ? profile.commandIds : [],
        // v2.3 功能配置（键盘按钮「门禁解锁」/键盘面板门禁开关）
        feature,
        // v4.0.9 共享文案源（键盘按钮提示等按语言取值）
        textSource: {
          texts: parseBotTexts(profile.texts),
          textsI18n: parseBotTextsI18n(profile.textsI18n),
        },
      },
    );
  }

  // 加群验证入口（Composer 模块）：chat_join_request 按「自动审核机器人」指定分发 ——
  // 未指定=只落库手动审核；指定其他机器人=忽略（竞态守卫）；指定本机器人=自动验证
  bot.use(createJoinVerifyComposer(botId ?? BigInt(0)));

  // 直连入群防线（v1.1.3）：普通邀请链接/被拉入群直接进来的成员 → 补验证，超时/失败踢出
  // 验证方式取收到事件的机器人（botId）的加群验证配置
  bot.on("chat_member", (ctx) => handleChatMemberUpdate(ctx, botId ?? BigInt(0)));

  // 群内验证 4 选 1 点选回调（v2.0.5）：非本模块 callback 原样放行后续中间件（菜单等）
  bot.on("callback_query:data", handleVerificationChoice);

  // v3.0.4 加群验证提示按钮回调（jv: 前缀，自定义消息内嵌按钮 → 私聊/群内回复验证码）：
  // 非 jv 回调原样放行后续中间件（官方菜单插件等）
  bot.on("callback_query:data", handleJoinPromptButton);

  // 加群验证：无状态问题（回复验证问题消息，隐私模式兼容）
  bot.use(codeQuestion.middleware());

  // 验证码输入宽松兑底（与主 bot index.ts 同序：codeQuestion 之后、指令之前）。
  // 严格隐私模式下仅处理「回复机器人消息」的输码；宽松模式下任意文本兜底。
  // 此前 multi-runtime 未注册该入口，菜单 bot 在宽松隐私模式/手动回复场景丢失验证码通道。
  bot.on("message:text", handleCodeInput);

  const gateFeature = feature;
  const withCommandGate = (
    name: string,
    runner: (ctx: BotContext) => Promise<void>,
  ): ((ctx: BotContext) => Promise<void>) => {
    const relock = gateFeature?.gateCommandsRelock === true;
    const required =
      gateFeature?.gate.enabled === true &&
      (gateFeature.gateCommandsRequired || relock);
    if (!required || !gateFeature) return runner;
    return async (ctx) => {
      const ok = await ensureGateUnlocked(botId ?? BigInt(0), gateFeature, ctx);
      if (!ok) return;
      await runner(ctx);
      if (relock && ctx.from) {
        const consumed = await consumeTgApiUnlock(botId ?? BigInt(0), BigInt(ctx.from.id));
        if (!consumed) {
          console.warn(`[gate] bot #${botId} command relock consumption found no active unlock for user ${ctx.from.id} (${name})`);
        }
      }
    };
  };

  // 指令菜单：「⌨️ 指令菜单」弹窗勾选的指令库条目（bots.config.commandIds）是唯一注册来源
  // —— 未勾选/清空 = 该机器人不注册任何指令（运行时绝不按指令库启用状态自行补注册）；
  // 弹窗保存后经 restartMenuBot 热更新，注册与 Telegram 指令菜单同步始终同源。
  const selectedIds = Array.isArray(profile.commandIds)
    ? profile.commandIds.map((id) => BigInt(id))
    : [];
  // 指令归属过滤（v2.1.13）：机器人私有指令（bot_commands.bot_id）仅本机器人可注册；
  // 群组私有指令注册仍是机器人级，群组限制由 runner 校验（scopeCommandRunnerToGroup）
  const library =
    selectedIds.length > 0
      ? await listBotCommandsByIds(selectedIds, botId !== undefined ? { botId } : undefined)
      : [];
  // 内置指令：注册真实处理器（含 adminOnly/私聊限定包装；库中未实现的条目回退为介绍回复）
  // v2.1.10：同步填充菜单「执行指令」按钮注册表 —— 内置指令按钮点击与手输 /指令 同源
  registerBuiltinCommandHandlers(
    bot,
    library
      .filter((item) => item.type === "builtin")
      .map((item) => ({ name: item.name, intro: item.intro, description: item.description })),
    menuCommands,
    withCommandGate,
  );

  const customItems = library.filter((item) => item.type === "custom");
  if (customItems.length > 0) {
    const group = new CommandGroup({
      matchOnlyAtStart: privacyMode,
      targetedCommands: privacyMode ? "ignored" : "optional",
    });
    for (const item of customItems) {
      const commandName = item.name;
      const intro = item.intro || item.description;
      // v2.1.13 群组私有指令：非绑定群组内不执行（含菜单按钮点击同一运行器）
      const runner: MenuCommandRunner = scopeCommandRunnerToGroup(
        item.groupId,
        commandName,
        async (ctx) => {
          await withCommandGate(commandName, async () => {
            // v4.0.8 /support = 客服支持 / 用户反馈入口（工单），与按钮交互同源
            if (commandName === SUPPORT_COMMAND_NAME) {
              await openSupportMenu(ctx as BotContext, "");
              return;
            }
            await ctx.reply(`⌨️ /${commandName}\n\n${intro}`);
          })(ctx as BotContext);
        },
      );
      // v2.1.10：同一运行器同步填充菜单「执行指令」按钮注册表 ——
      // 按钮点击与手输 /指令 完全同源真实执行
      menuCommands?.runners.set(commandName, runner);
      group.command(commandName, item.description, runner);
    }
    bot.use(group);
  }

  // v3.0.6 群管家套件：消息级处理器按功能面板开关装配（指令本体走内置指令库 +
  // 指令菜单勾选，见 builtin-commands.ts）。顺序：签到裸词 → 关键词自动回复 →
  // 违规词防护，三者命中即消费，未命中放行 next()（AI 客服等后续处理器不受影响）。
  // 注意：违规词防护必须在签到/关键词之后装配不影响语义 —— 它命中即消费是为了
  // 删除后的消息不再触发其它回复，非命中时一律放行。
  registerCheckinBareText(bot, feature);
  registerKeywordAutoReply(bot, feature);
  registerBadwordModeration(bot, feature);

  const syncCommandList = filterTelegramMenuCommands(library).map((item) => ({
    command: item.name,
    description: item.description.slice(0, 256),
  }));
  // 返回后台同步任务：setMyCommands 写入 Telegram（网络调用，不阻塞轮询启动）
  return async () => {
    await bot.api.setMyCommands(syncCommandList).catch((error) => {
      console.warn("setMyCommands failed:", error);
    });
  };
}

/**
 * 确保实例具备验证/指令能力（幂等）：capabilitiesReady=false 时才注册。
 * polling、webhook、acquireMenuBot 兑底三条路径都必须经过本函数，
 * 否则 webhook/兑底实例是裸实例，加群申请/指令/输码全部静默落空
 * （2026-11-03 webhook 全链路实测抓到的生产级缺陷）。
 */
async function ensureMenuBotCapabilities(
  instance: MenuBotInstance,
  row: BotRow,
  profile: BotProfileConfig,
  effectivePrivacy: boolean,
): Promise<() => Promise<void>> {
  if (instance.capabilitiesReady) return async () => undefined;
  // v2.1.10：菜单配置 + 「执行指令」按钮注册表随能力注册一并传入
  //（TGAPI 机器人据此安装按钮驱动新流程；普通机器人据此填充自定义指令运行器）
  const menuConfig = parseBotMenuConfig(row.menuConfig);
  // v2.3 功能面板配置（内嵌按钮/指令/键盘开关 + 界面互斥 + 门禁/加群验证）
  const feature = parseBotFeatureConfig(row.config, countMenuStats(menuConfig.root).buttons > 0);
  const syncCommands = await registerBotCapabilities(
    instance.bot,
    profile,
    effectivePrivacy,
    row.id,
    instance.menuCommands,
    menuConfig,
    feature,
  );
  // TGAPI申请 机器人是纯私聊对话工具机器人：AI 客服等附加能力不叠加
  if (profile.aiSupport?.enabled && !profile.tgapi?.enabled) {
    registerAiSupport(instance.bot, profile.aiSupport, row.id);
  }
  instance.capabilitiesReady = true;
  return syncCommands;
}

/** 启动选项（v2.1.0 按需化） */
interface StartMenuBotOptions {
  /**
   * 是否推送 Telegram 侧档案/指令（setMyName/setMyDescription/setMyShortDescription/
   * setMyCommands/setChatMenuButton/setMyDefaultAdministratorRights）。
   * 仅管理后台显式操作（保存/新建/启停机器人 → restartMenuBot）默认触发；
   * 进程启动 / 运行时恢复 / 全局传输变更（startMenuBots 路径）一律静默启动 ——
   * 档案本就持久化在 Telegram 侧，启动重放纯属多余网络调用（且在代理抖动时
   * 会在 dev 首次请求/首页加载时刷网络报错）。
   */
  syncProfile?: boolean;
}

async function startMenuBot(row: BotRow, options: StartMenuBotOptions = {}): Promise<void> {
  const syncProfile = options.syncProfile ?? true;
  const instances = registry();
  if (row.token === config.bot.token) {
    console.warn(`Menu bot #${row.id} uses the main bot token; skip separate polling instance`);
    return;
  }
  const existing = instances.get(Number(row.id));
  if (existing?.running && existing.mode === "polling") return;

  // 解析生效模式与隐私（v2.0.2：单项配置 > 全局配置 > auto=Webhook；
  // Node 未配置 Webhook Base URL 时回退轮询）
  const { getTelegramRuntimeSettings, applyBotTransport } = await import("@/services/bot-transport");
  const global = await getTelegramRuntimeSettings();
  const profile = parseBotProfile(row.config);
  const mode = resolveEffectiveTransportWithFallback(
    profile.transportMode ?? "inherit",
    global.transportMode,
    isEdgeRuntime(),
    Boolean(global.webhookBaseUrl),
  );
  const effectivePrivacy = resolveEffectivePrivacy(
    profile.privacyModeSetting ?? "inherit",
    profile.privacyMode,
    global.privacyEnabled,
  );

  // Webhook 模式：本进程不轮询，注册 Webhook 后即返回。
  // 实例必须具备完整验证/指令能力（webhook 路由复用本实例处理全部更新）——
  // 此前本分支只建裸实例不注册能力，webhook 收到的加群申请/指令全部静默落空。
  if (mode === "webhook") {
    let instance: MenuBotInstance;
    if (existing) {
      if (existing.running) {
        // 由轮询切换而来：先停掉长轮询，避免与 Webhook 双消费
        try {
          await existing.bot.stop();
        } catch {
          /* never-started instance */
        }
        runningTokens().delete(row.token);
      }
      instance = { ...existing, mode: "webhook", running: false, transportState: null, started: false, startError: null };
    } else {
      instance = await createMenuBot(row, parseBotMenuConfig(row.menuConfig), "webhook");
    }
    // 能力幂等补齐：轮询切换来的实例已具备则跳过；新建/历史裸实例在此注册
    const syncCommandsWebhook = await ensureMenuBotCapabilities(instance, row, profile, effectivePrivacy);
    instances.set(Number(row.id), instance);
    const applied = await applyBotTransport(
      { token: row.token, botId: String(row.id), webhookRoute: global.webhookRoute },
      "webhook",
      global.webhookBaseUrl,
    );
    // 部署结果必须落到实例上（此前只进 console，管理后台完全看不到成败）
    instance.transportState = { ok: applied.ok, error: applied.error, url: applied.url };
    console.log(
      `Menu bot #${row.id} transport=webhook ${applied.ok ? `registered: ${applied.url}` : `register failed: ${applied.error ?? "?"}`}`,
    );
    // 指令菜单同步后台执行（与轮询路径同款：不阻塞返回；v2.1.0 按需化 —— 仅显式操作触发）
    if (syncProfile) void syncCommandsWebhook();
    return;
  }

  // 轮询模式：确保没有残留 Webhook 抢走更新（幂等自愈）
  if (existing?.running) return;

  // 同 Token 去重：多个机器人条目可共用同一 Token（如「交付机器人」与「加群验证机器人」），
  // Telegram 仅允许一个 getUpdates 轮询实例，后创建的条目跳过轮询（仅作为配置实体存在）。
  if (runningTokens().has(row.token)) {
    console.warn(
      `Menu bot #${row.id} token already polled by another bot entry; skip duplicate polling instance`,
    );
    return;
  }

  // 【v2.0.10 远程消费者守卫】轮询启动前探测该 Token 是否已被另一环境（典型：线上
  // Cloudflare Pages 的 Webhook 消费者）接管 —— getUpdates 与 Webhook 在 Telegram
  // 侧严格互斥：此前本地轮询启动时无条件 deleteWebhook，会直接掐断线上事件推送
  // （新群组的 my_chat_member 丢失、线上库永远登记不了），且全部更新被本地轮询
  // 吃进本地库（2026-11-07「线上获取不到新创建的群组、沙盒却能看到」事故根因）。
  //
  // 默认一律让位（含显式 polling 配置 —— 历史遗留的显式配置同样会悄悄掐断线上，
  // 沙盒实测：全局 transport_mode=polling 的遗留配置让初版「显式放行」守卫失效）。
  // 确需本环境接管（本地调试机器人）时设置环境变量 TG_FORCE_LOCAL_POLLING=1，
  // 或先在远程环境停用其 Webhook。
  const explicitPolling =
    resolveEffectiveTransport(profile.transportMode ?? "inherit", global.transportMode) === "polling";
  {
    const { probeRemoteWebhook } = await import("@/services/bot-transport");
    const remote = await probeRemoteWebhook(row.token);
    // v2.1.10 类型收窄修复：probeRemoteWebhook 恒返回对象（none/active/unknown），
    // 旧 truthy 判断会把 status="none"（无远程消费者）误判为存在远程消费者，
    // 导致轮询机器人永远拒绝启动（v2.1.9 遗留回归）。按 status 精确分支：
    if (remote.status === "active") {
      const forced = process.env.TG_FORCE_LOCAL_POLLING === "1";
      const intent = explicitPolling ? "显式配置了本地长轮询" : "隐式回退本地轮询";
      if (!forced) {
        console.warn(
          `[multi-runtime] Menu bot #${row.id} ${intent}，检测到远程 Webhook 消费者（${remote.url}，待处理更新 ${remote.pendingUpdateCount} 条），` +
            "本地长轮询已停用：getUpdates 与 Webhook 互斥，删除远程 Webhook 会掐断另一环境（如线上部署）的事件推送。" +
            "如需本环境接管，请设置 TG_FORCE_LOCAL_POLLING=1 或先在远程环境停用其 Webhook。",
        );
        return;
      }
      console.warn(
        `[multi-runtime] Menu bot #${row.id} ${intent}，检测到远程 Webhook 消费者（${remote.url}），` +
          "但 TG_FORCE_LOCAL_POLLING=1 —— 按强制接管执行，远程 Webhook 将被删除（远程环境停止收到该机器人事件）。",
      );
    } else if (remote.status === "unknown") {
      // v2.1.9 语义：探测连续失败（无法判定）时严禁删除/接管任何 Webhook —— 宁可让位
      console.warn(
        `[multi-runtime] Menu bot #${row.id} 远程 Webhook 探测连续失败（无法判定是否存在线上消费者），` +
          "本地长轮询已停用：按让位处理避免掐断线上事件推送；确需本环境接管，请设置 TG_FORCE_LOCAL_POLLING=1。",
      );
      return;
    } else {
      console.log(
        `[multi-runtime] Menu bot #${row.id} 未探测到远程 Webhook 消费者（无 webhook），按本地轮询启动` +
          `${explicitPolling ? "（显式配置）" : "（隐式回退）"}。`,
      );
    }
  }

  if (existing) {
    try {
      await existing.bot.stop();
    } catch {
      /* ignore stop errors for a bot that never started */
    }
    instances.delete(Number(row.id));
  }

  const menuConfig = parseBotMenuConfig(row.menuConfig);
  const instance = await createMenuBot(row, menuConfig, "polling");
  instances.set(Number(row.id), instance);

  // v1.1.1 性能修复：只等中间件注册 + 指令库读取（毫秒级，不碰网络），
  // 轮询立即启动；官方资料/指令菜单/deleteWebhook 全部并行后台执行，
  // 管理后台保存机器人不再被逐个串行的 Telegram API 调用拖到 10s+。
  // （能力注册含 AI 客服，统一走 ensureMenuBotCapabilities 幂等入口）
  let syncCommands: () => Promise<void> = async () => undefined;
  try {
    syncCommands = await ensureMenuBotCapabilities(instance, row, profile, effectivePrivacy);
  } catch (error) {
    console.warn(`Menu bot #${row.id} capabilities register failed:`, error);
  }

  // grammY 官方「long polling 错误自动重启」生产模式（详见 ./polling-restart.ts）：
  // bot.catch 只兜 update 处理错误；polling 循环自身的致命错误（getMe 初始化失败 /
  // getUpdates 401/409 rethrow 等）从 bot.start() 的 Promise 抛出，官方文档要求调用方
  // 捕获，否则机器人永久停止且无人恢复。此处自动重启并完整记录每次错误（绝不吞错），
  // 仅 401（token 永久无效）与实例已被替换时不重启。
  void runPollingWithAutoRestart(
    instance.bot,
    {
      // 显式声明更新类型（v1.1.3）：确保 chat_member（直连入群防线）与
      // callback_query（菜单按钮）必定送达，不受同步操作遗留 allowed_updates 影响
      allowed_updates: [...POLLING_ALLOWED_UPDATES],
      // 短轮询窗口（0 = 立即返回不持连接）：中转/受限网络无法承载持连接长轮询，
      // 实测 timeout>0 的 getUpdates 在代理侧被随机抬断，bot 显示已启动却收不到任何更新
      timeout: LONG_POLL_TIMEOUT_SECONDS,
      onStart: (me) => {
        // Telegram 侧确认启动成功（getMe 已过）：部署状态以此为凭，不预先假报成功
        instance.started = true;
        instance.transportState = { ok: true, url: `@${me.username ?? row.id}` };
        console.log(`Menu bot #${row.id} started: @${me.username}`);
      },
    },
    {
      label: `Menu bot #${row.id}`,
      // 每次轮询致命错误（401/409/网络）都记录到实例（部署状态展示与日志双出口，绝不静默）
      onError: (error) => {
        instance.startError = error instanceof Error ? error.message : String(error);
      },
      shouldContinue: (error) =>
        // 实例已被替换/移除（stopMenuBot / restartMenuBot / 同 token 去重）→ 交由新实例接管
        instances.get(Number(row.id)) === instance &&
        // 401 = token 永久无效（grammY 官方对 unauthorized 直接 rethrow 不重试）
        isPollingRestartable(error),
      onExit: () => {
        if (instances.get(Number(row.id)) === instance) {
          instance.running = false;
          runningTokens().delete(row.token);
        }
      },
    },
  );
  instance.running = true;
  runningTokens().add(row.token);

  // Telegram 侧配置同步（互相独立，并行后台执行，单调用有传输层超时兜底）。
  // v2.1.0 按需化：档案/指令推送仅在管理后台显式操作时执行（syncProfile）；
  // 启动路径只做传输应用（deleteWebhook 确保 getUpdates 不与残留 Webhook 互斥）
  void Promise.allSettled([
    applyBotTransport(
      { token: row.token, botId: String(row.id), webhookRoute: global.webhookRoute },
      "polling",
      global.webhookBaseUrl,
    ),
    ...(syncProfile ? [applyBotProfile(instance.bot, profile), syncCommands()] : []),
  ]);
}

export async function startMenuBots(): Promise<void> {
  // v2.1.0 按需化：本函数的三处调用方（instrumentation 进程启动 /
  // telegram-sync 运行时恢复 / bot-transport 全局传输变更）都不是档案操作 ——
  // 静默启动，不推送档案/指令（dev 模式下首次请求触发 instrumentation，
  // 此前会在打开首页时对每个 bot 重放 setMyName/setMyCommands/… 并刷网络报错）。
  // 档案/指令推送的按需入口：管理后台保存机器人（restartMenuBot）/ 应用档案 /
  // 同步指令（syncBotCommandsToTelegram）。
  const rows = await listEnabledBots();
  for (const row of rows) {
    try {
      await startMenuBot(row, { syncProfile: false });
    } catch (error) {
      console.error(`Failed to start menu bot #${row.id}:`, error);
    }
  }
}

/**
 * 管理端动作防挂保护（v2.2.5）：删除/停用机器人时 Telegram 侧清理
 * （deleteWebhook / bot.stop 保存 offset 的 getUpdates）是纯网络调用，
 * 网络不可达（如代理关闭且直连被墙）时可能等待出站超时 —— 绝不阻塞管理端
 * 动作：超时放弃等待并完整记录日志（registry 已先行移除实例，轮询
 * abortController 已同步触发，放弃等待不影响停止语义）。
 */
async function withStopTimeout<T>(task: Promise<T>, label: string, timeoutMs = 8000): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} 超时（${timeoutMs / 1000}s，放弃等待，实例已移除）`)),
      timeoutMs,
    );
  });
  if (typeof timer === "object" && timer && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }
  try {
    return await Promise.race([task, timeout]);
  } catch (error) {
    console.warn(`[multi-runtime] ${label}:`, error instanceof Error ? error.message : error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export interface StopMenuBotOptions {
  /**
   * 跳过 Webhook 注销（restartMenuBot 专用）：重启紧随其后的 setWebhook 会原子覆盖
   * 同一回调地址；而 stop 的 deleteWebhook 带 8s 超时放弃等待 —— 放弃后请求仍在途，
   * 与随后 setWebhook 无序到达 Telegram 时会把刚注册的 Webhook 掐掉
   * （2026-11-11「部署成功后机器人全场景静默、getWebhookInfo url 为空」事故根因）。
   * 停用/删除路径（不会紧跟 setWebhook）保持注销语义不变。
   */
  skipWebhookDelete?: boolean;
}

export async function stopMenuBot(botId: bigint, options: StopMenuBotOptions = {}): Promise<void> {
  const instance = registry().get(Number(botId));
  if (!instance) return;
  instance.running = false;
  registry().delete(Number(botId));
  try {
    const rows = await listEnabledBots();
    for (const row of rows) {
      if (Number(row.id) === Number(botId)) runningTokens().delete(row.token);
    }
  } catch (error) {
    console.error(`[multi-runtime] 停止机器人 #${String(botId)} 时读取启用列表失败:`, error);
  }
  // Webhook 模式实例：停止时同步注销 Webhook，避免 Telegram 继续推送到已停用机器人
  if (instance.mode === "webhook") {
    if (options.skipWebhookDelete) return;
    await withStopTimeout(
      instance.bot.api.deleteWebhook({ drop_pending_updates: false }),
      `Menu bot #${String(botId)} deleteWebhook`,
    );
    return;
  }
  await withStopTimeout(instance.bot.stop(), `Menu bot #${String(botId)} stop`);
}

export async function restartMenuBot(botId: bigint): Promise<void> {
  // 重启 = stop 后紧接 startMenuBot，按生效传输模式重新注册传输（webhook=setWebhook
  // 原子覆盖 / polling=deleteWebhook 后轮询）。stop 的 deleteWebhook 带 8s 超时放弃
  // 等待，在途请求与随后 setWebhook 无序到达 Telegram 时会把刚注册的 Webhook 掐掉
  // （2026-11-11「部署成功后机器人全场景静默」事故根因），重启路径一律跳过注销；
  // 停用/删除（不会紧跟 setWebhook）保持注销，避免 Telegram 向已停用机器人继续推送。
  const row = await getBot(botId).catch(() => null);
  await stopMenuBot(botId, { skipWebhookDelete: Boolean(row?.enabled) });
  if (!row || !row.enabled) return;
  // 管理后台显式重启 = 按需推送档案/指令（syncProfile 默认 true）
  await startMenuBot(row);
}

export async function stopAllMenuBots(): Promise<void> {
  const instances = Array.from(registry().keys());
  for (const botId of instances) {
    await stopMenuBot(BigInt(botId)).catch((error: unknown) => {
      console.error(`[multi-runtime] 全局停止时停止机器人 #${botId} 失败:`, error);
    });
  }
}

export interface MenuBotHandle {
  bot: Bot<BotContext>;
}

export async function acquireMenuBot(botId: bigint): Promise<MenuBotHandle | null> {
  const row = await getBot(botId);
  if (!row) return null;
  const running = registry().get(Number(botId));
  if (running) {
    return { bot: running.bot };
  }
  const menuConfig = parseBotMenuConfig(row.menuConfig);
  const instance = await createMenuBot(row, menuConfig, "polling");
  // 兑底实例必须具备完整能力（验证/指令/输码通道），否则 webhook 更新静默落空。
  // 隐私解析与 startMenuBot 同款：单项配置 > 全局配置 > 默认开启。
  const profile = parseBotProfile(row.config);
  const { getTelegramRuntimeSettings } = await import("@/services/bot-transport");
  const globalSettings = await getTelegramRuntimeSettings();
  const effectivePrivacy = resolveEffectivePrivacy(
    profile.privacyModeSetting ?? "inherit",
    profile.privacyMode,
    globalSettings.privacyEnabled,
  );
  await ensureMenuBotCapabilities(instance, row, profile, effectivePrivacy);
  registry().set(Number(botId), instance);
  return { bot: instance.bot };
}

/**
 * 立即同步机器人指令菜单（不重启轮询实例）：
 * 读取 bots.config.commandIds 选中的指令库条目，调用 setMyCommands 写入 Telegram。
 */
export async function syncBotCommandsToTelegram(botId: bigint): Promise<{
  ok: boolean;
  count: number;
  error?: string;
}> {
  const row = await getBot(botId);
  if (!row) {
    return { ok: false, count: 0, error: "机器人不存在" };
  }
  const profile = parseBotProfile(row.config);
  // 唯一来源：「⌨️ 指令菜单」弹窗勾选（bots.config.commandIds）；未勾选 = 清空 Telegram 指令菜单
  // 指令归属过滤（v2.1.13）：机器人私有指令不出现在其他机器人的 Telegram 指令菜单
  const selectedIds = Array.isArray(profile.commandIds)
    ? profile.commandIds.map((id) => BigInt(id))
    : [];
  const library =
    selectedIds.length > 0 ? await listBotCommandsByIds(selectedIds, { botId }) : [];
  const menuCommands = filterTelegramMenuCommands(library).map((item) => ({
    command: item.name,
    description: item.description.slice(0, 256),
  }));
  try {
    const running = registry().get(Number(botId));
    const api = running?.bot.api ?? new Bot(row.token, telegramBotClientOptions()).api;
    if (menuCommands.length > 0) {
      await api.setMyCommands(menuCommands);
    } else {
      await api.setMyCommands([]);
    }
    return { ok: true, count: menuCommands.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, count: 0, error: message };
  }
}
