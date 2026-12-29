import { Bot, type Context } from "grammy";
import type { InlineKeyboardMarkup, MessageEntity } from "grammy/types";
import { CommandGroup } from "@grammyjs/commands";
import { StatelessQuestion } from "@grammyjs/stateless-question";
import type { BotContext } from "../context";
import { htmlEscape } from "@/utils/html";
import {
  consumeTgApiUnlock,
  getGroupSettings,
  getTgApiBotUser,
  getTgApiUnlock,
  listBotCommandsByIds,
  saveTgApiBotUser,
} from "@/database/operations";
import { approveTelegramJoinRequest } from "@/services/approval";
import {
  countMenuStats,
  isValidTgApiPlatformValue,
  renderMenuMarkup,
  renderMenuTemplate,
  scopeCommandRunnerToGroup,
  varsFromContext,
  type MenuCommandRegistry,
  type MenuCommandRunner,
  type MenuTgApiResponse,
} from "@/services/bot-menu";
import type { BotMenuConfig } from "@/services/bot-menu";
import {
  deriveTgApiShortName,
  negotiateTgApiLang,
  renderTgApiTextTemplate,
  resolveTgApiTexts,
  tgApiInterfaceMode,
  TGAPI_APP_PLATFORMS,
  resolveTgApiSystemTexts,
  tgApiPlatformLabels,
  type TgApiBotConfig,
  type TgApiLang,
} from "@/services/tgapi-config";
import { resolveTgApiLanguageValue } from "@/services/tgapi-language";
import type { BotTextSource } from "@/services/bot-messages";
import { filterTelegramMenuCommands } from "@/services/telegram-commands";
import type { TgOrgScrapeResult } from "@/services/my-telegram-org";
import {
  createTgApiApp,
  getTgApiApp,
  sendTgApiLoginCode,
  verifyTgApiLoginCode,
} from "@/services/tgapi-apply-transport";
import {
  briefError,
  buildAlreadyAppliedHTML,
  buildAppResultHTML,
  classifyTgApiFlowError,
  extractPhoneNumber,
  extractTgWebLoginCode,
} from "@/services/tgapi-flow-text";
import { registerBuiltinCommandHandlers } from "./builtin-commands";
import { registerTgApiConversation } from "./tgapi-conversation";
import { clickedButtonText, openSupportMenu, SUPPORT_COMMAND_NAME } from "./support";
import type { BotFeatureConfig } from "@/services/bot-feature-config";
import {
  checkTgApiGateBan,
  checkTgApiGateMethod,
  clearTgApiGateBanFails,
  createTgApiGateRouter,
  persistTgApiUnlock,
  recordTgApiGateFailAndBan,
  sendTgApiStarsInvoice,
  verifyTgApiUnlockCode,
} from "../tgapi-gate";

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
 * TGAPI申请 机器人（v2.1.10）—— my.telegram.org APP 申请对话流程 +
 * 按钮驱动交互（参照 My-Telegram-Api-Bot 交互形态重做门禁体验）。
 *
 * 申请状态机（当前项目对话流程实现）：
 * 手机号 ──▶ POST /auth/send_password → random_hash（会话落库）
 *         ──▶ AFTER_RECVD_CODE_TEXT（等待 Telegram 登录码）
 * 登录码 ──▶ POST /auth/login → stel_token Cookie ──▶ GET /apps 抓取
 *         ├─ 已有 APP → 解析 app_id/api_hash/MTProto 服务器 → 结果消息
 *         └─ 无 APP   → POST /apps/create（APP 参数）→ 重新抓取 → 结果消息
 * /start 在任意阶段重入（fallback 语义一致）。
 *
 * v2.1.10 按钮驱动流程（详见 registerTgApiHandlers 注释）：
 * /start（未解锁）──▶ 欢迎文案 + 「🔐 授权认证」内嵌按钮
 * 点按钮 ──▶ force-reply 要求在输入框输入验证码 ──▶ 外部 API 核验
 * 通过   ──▶ 验证成功消息 + 管理端「消息内嵌按钮」配置渲染的菜单键盘
 * （每个按钮对应一个 /xxx 指令，点击等同手输指令；需要输入的在输入框输入，
 * 可选择的用内嵌按钮列出；指令只在「⌨️ 指令菜单」弹窗勾选后才注册响应）。
 * 群组 /start@本机器人 同样响应欢迎消息（群内授权引导私聊完成）。
 *
 * v2.1.10 文案与默认值全面中性化：不携带任何第三方推广链接、部署宣传与署名
 *（历史配置中的旧垃圾常量读取时自动迁移）。
 *
 * 历史变更（保留语义）：
 * - v2.1.7：中英文双语 + /language 切换；申请人自定义 APP（askAppDetails）；
 *   解锁一次永久有效（tgapi_unlocks，管理端手动撤销除外）。
 * - v2.1.6 增值门禁：captcha=外部 API 验证码（verifyCodeExternally）/
 *   stars=Telegram 星星支付发票（sendInvoice XTR）两种解锁方式。
 */

/** 星星支付发票 payload 前缀 */
const UNLOCK_PAYLOAD_PREFIX = "tgapi_unlock:";

/** 解锁无状态问题 id（每个 TGAPI 机器人实例独立安装，互不串扰） */
const TGAPI_UNLOCK_QUESTION_ID = "tgapi-unlock";

/** 欢迎消息「🔐 授权认证」内嵌按钮 callback（v2.1.10） */
const TGAPI_UNLOCK_CALLBACK = "tgapi:unlock";

/**
 * TGAPI 内置功能动态按钮 callback 前缀（v2.1.16）：非菜单消息上的功能按钮
 *（如「已创建 → 💎 我的API」提示消息）使用原生 callback_data，
 * 与 @grammyjs/menu 的菜单按钮（data 含 "/" 分段）互不串扰。
 */
const TGAPI_FUNC_CALLBACK_PREFIX = "tgapi_func:";

/**
 * TGAPI 申请机器人只负责自动批准自己的普通申请群，不得抢处理开启了新成员审核的群。
 * 目标群若已指定自动审核机器人（例如 #2 看门狗）或启用了人工审核，TGAPI 必须忽略
 * chat_join_request，避免与真正的加群验证机器人竞态并绕过验证码。
 */
async function shouldAutoApproveTgApiJoinRequest(
  botId: bigint,
  chatId: bigint,
): Promise<boolean> {
  const settings = await getGroupSettings(chatId);
  if (!settings) return true;
  if (settings.requireApproval || settings.joinVerifyBotId !== null) {
    console.log(
      `[TGAPI] join request ignored: chat ${chatId} has approval workflow ` +
        `(requireApproval=${settings.requireApproval}, designatedBot=${settings.joinVerifyBotId === null ? "manual" : `#${String(settings.joinVerifyBotId)}`}); ` +
        `TGAPI bot #${botId} will not bypass it`,
    );
    return false;
  }
  return true;
}

/** 申请人自定义 APP 名称/描述的长度上限（my.telegram.org 表单约束） */
const APP_TITLE_MAX_LENGTH = 32;
const APP_DESCRIPTION_MAX_LENGTH = 200;

/**
 * 注册 TGAPI申请 机器人全部能力（multi-runtime 专用入口）。
 *
 * v2.1.10 按钮驱动新流程（参照 My-Telegram-Api-Bot 交互形态）：
 * - /start（私聊，未解锁）：图3 欢迎文案 + 底部内嵌按钮「🔐 授权认证」；
 * - 点「授权认证」→ force-reply 要求在输入框输入验证码（需要输入的在输入框输入）；
 * - 核验通过 → 验证成功消息 + 管理端「消息内嵌按钮」配置真实渲染的菜单键盘
 *   （图4：每个按钮对应一个 /xxx 指令，可以选择的用内嵌按钮列出供选择）；
 * - 「执行指令」按钮点击等同用户手输 /指令：与「⌨️ 指令菜单」弹窗勾选同源真实执行
 *   （v2.1.11：指令注册唯一来源 = 指令菜单弹窗勾选，bots.config.commandIds；
 *   运行时绝不按指令库启用状态自行补注册，未勾选的指令一律不响应）；
 * - /start（群组）：同样响应欢迎消息（v2.1.10 修复群里 /start@机器人无响应），
 *   群内点「授权认证」引导私聊完成（验证码绝不在群里输入，避免泄露）。
 *
 * 返回指令同步任务（「⌨️ 指令菜单」弹窗勾选指令同步到 Telegram 指令菜单）。
 *
 * v2.1.14 指令来源彻底收敛（不再有任何硬编码注册的「TGAPI 自有指令」）：
 * - /start：唯一启动指令，但必须自行配置 —— 仅当管理员在「⌨️ 指令菜单」弹窗勾选
 *   指令库 /start 条目（bots.config.commandIds 包含其 id）时才注册响应（执行
 *   TGAPI 启动语义而非通用欢迎指令）；未勾选 = 不注册、不响应；
 * - 语言切换：不再是 /language 指令 —— 管理端在「消息内嵌按钮」配置
 *   「语言切换」按钮（action.type=language，菜单设计器 TGAPI 机器人专属选项），
 *   点击后在 中文/English 间切换并回复确认。
 */
export interface TgApiHandlerOptions {
  /** 该机器人「消息内嵌按钮」配置（bots.menu_config）：解锁成功后随消息真实渲染 */
  menuConfig: BotMenuConfig;
  /** 菜单「执行指令」按钮的指令运行器注册表（multi-runtime 按实例创建） */
  registry: MenuCommandRegistry;
  /** 「⌨️ 指令菜单」弹窗勾选的指令库条目 id（bots.config.commandIds）：指令注册唯一来源 */
  commandIds: number[];
  /** v2.3 机器人功能配置（自定义键盘按钮「门禁解锁」/键盘面板门禁开关前置校验） */
  feature?: BotFeatureConfig;
  /** v4.0.9 机器人共享文案源（键盘按钮「指令不可用/链接不可用/内容为空」等提示按语言取值） */
  textSource: BotTextSource;
}

export async function registerTgApiHandlers(
  bot: Bot<BotContext>,
  cfg: TgApiBotConfig,
  botId: bigint,
  options: TgApiHandlerOptions,
): Promise<() => Promise<void>> {
  const { menuConfig, registry } = options;
  // TGAPI「菜单和键盘」弹窗的界面开关必须参与运行时判定：none=两者都不展示，
  // inline=仅内嵌按钮，keyboard=仅自定义键盘。旧配置缺字段时维持兼容默认。
  const menuEnabled = options.feature?.menu.enabled ?? true;
  const keyboardEnabled = options.feature?.keyboard.enabled ?? Boolean(cfg.customKeyboard);

  /** 会话语言偏好优先，未设置按用户 language_code 协商（zh* → 中文，其余 → 英文；v4.0.9 支持追加语言） */
  function langOf(ctx: BotContext): TgApiLang {
    return negotiateTgApiLang(cfg, ctx.session.tgapiLang, ctx.from?.language_code);
  }

  // ---------------------------------------------------------------------------
  // 指令注册来源（唯一：机器人管理页「⌨️ 指令菜单」弹窗勾选，bots.config.commandIds）
  // —— 内嵌按钮模式与自定义键盘对话模式共用同一份勾选与同步任务
  // ---------------------------------------------------------------------------
  const selectedIds = options.commandIds
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0)
    .map((id) => BigInt(id));
  // 指令归属过滤（v2.1.13）：机器人私有指令仅本 TGAPI 机器人可注册；
  // 群组私有指令注册是机器人级，群组限制由 runner 校验（scopeCommandRunnerToGroup）
  // v2.3 功能面板开关：指令菜单显式开启才注册/同步（关闭 = 不注册不响应，
  // 与机器人管理「功能配置」弹窗同一语义；旧数据无该字段时按勾选推断 = 开）
  const commandsEnabled =
    options.feature?.commands.enabled ??
    (selectedIds.length > 0);
  const selectedItems =
    commandsEnabled && selectedIds.length > 0
      ? await listBotCommandsByIds(selectedIds, { botId })
      : [];
  // 指令同步（v2.1.14）：仅勾选的指令写入 Telegram 指令菜单
  //（Telegram 上限 100 条，超出部分按顺序截断）；描述与 syncBotCommandsToTelegram
  // 同一规则（指令库条目 description > intro > 名称）。
  const myCommands = filterTelegramMenuCommands(selectedItems).slice(0, 100).map((item) => ({
    command: item.name,
    description: (item.description || item.intro || item.name).slice(0, 256),
  }));
  const syncCommands = async (): Promise<void> => {
    await bot.api.setMyCommands(myCommands).catch((error: unknown) => {
      console.warn(`TGAPI bot #${botId} setMyCommands failed:`, error);
    });
  };

  // ---------------------------------------------------------------------------
  // v2.2.0 自定义键盘对话流程（与消息内嵌按钮互斥）；v2.2.6 生效模式解耦：
  // interfaceMode（checkbox 单选，保存并部署后生效）决定渲染哪种界面，
  // customKeyboard 仅是可附加属性 —— 配置保留不清除，切回内嵌模式不丢配置。
  // 旧数据无 interfaceMode 时 tgApiInterfaceMode 按原语义（customKeyboard 非空）推断。
  // 生效条件 = 键盘模式 && 键盘配置非空（空键盘回落内嵌按钮）。
  // ---------------------------------------------------------------------------
  if (keyboardEnabled && tgApiInterfaceMode(cfg) === "keyboard" && cfg.customKeyboard) {
    await registerTgApiConversation(bot, {
      cfg,
      botId,
      keyboard: cfg.customKeyboard,
      registry,
      feature: options.feature,
      textSource: options.textSource,
    });
    // 加群申请自动通过（与内嵌模式同一能力，对话模式下仍需生效）
    bot.on("chat_join_request", async (ctx) => {
      const joinRequest = ctx.chatJoinRequest;
      if (!joinRequest) return;
      const { from: requestUser, chat } = joinRequest;
      if (!(await shouldAutoApproveTgApiJoinRequest(botId, BigInt(chat.id)))) return;
      const approval = await approveTelegramJoinRequest(BigInt(chat.id), BigInt(requestUser.id), ctx.api);
      console.log(
        `TGAPI bot #${botId} join request: user ${requestUser.id} ` +
          `to chat ${chat.id} -> ${approval.success ? "auto-approved" : `failed: ${approval.error ?? "unknown"}`}`,
      );
    });
    console.log(
      `TGAPI bot #${botId} custom keyboard mode active (inline menu suppressed by mutual exclusion)`,
    );
    return syncCommands;
  }

  // ---------------------------------------------------------------------------
  // 解锁门禁：外部 API 验证码（stateless-question force_reply，与加群验证同款交互）
  // 核验/落库统一走 tgapi-gate.ts 通用门禁组件（真实外部 API 核验 + 落库回读）
  // ---------------------------------------------------------------------------
  const gateDeps = { cfg, botId };

  const unlockQuestion = new StatelessQuestion<BotContext>(
    TGAPI_UNLOCK_QUESTION_ID,
    async (ctx) => {
      const from = ctx.from;
      const lang = langOf(ctx);
      const code = ctx.message?.text?.trim() ?? "";
      if (!from || from.is_bot || !code) return;
      const unlocked = await getTgApiUnlock(botId, BigInt(from.id));
      if (unlocked) {
        // 用户回复的是历史解锁提示：已解锁则引导直接开始（不重复核验，解锁一次永久有效）
        if (!ctx.session.tgapi?.state) {
          await beginApplication(ctx, lang);
        }
        return;
      }
      await handleUnlockAttempt(ctx, lang, code);
    },
  );

  /** 外部 API 核验解锁码（通用门禁组件共享实现：真实外部 API 核验 + 落库回读） */
  async function handleUnlockAttempt(ctx: BotContext, lang: TgApiLang, code: string): Promise<void> {
    const from = ctx.from;
    if (!from) return;
    const sys = resolveTgApiSystemTexts(cfg, lang);
    if (cfg.unlockMode !== "captcha") {
      await sayText(ctx, sys.switchedToStars);
      return;
    }
    // v4.0.6 风控硬控：封禁中的用户不接受验证码输入（到期懒判定放行）
    const ban = await checkTgApiGateBan(gateDeps, BigInt(from.id));
    if (ban.banned) {
      await sayText(ctx, sys.gateBanActive(ban.remainingMinutes));
      return;
    }
    const check = await checkTgApiGateMethod(gateDeps);
    if (check.kind === "method-missing") {
      await sayText(ctx, sys.methodMissing);
      return;
    }
    if (check.kind === "method-unavailable") {
      await sayText(ctx, sys.methodUnavailable);
      return;
    }
    if (check.kind === "method-config-invalid") {
      await sayText(ctx, sys.methodConfigInvalid);
      return;
    }
    const result = await verifyTgApiUnlockCode(
      gateDeps,
      check.apiConfig,
      { userId: BigInt(from.id), username: from.username ?? null, code },
      {
        onNetworkRetry: async () => {
          await sayText(ctx, sys.networkRetry);
        },
      },
    );
    if (!result.ok) {
      if (result.networkError) {
        // 网络故障不计入用户侧任何代价，明确说明并附带具体原因便于管理员排查
        await sayText(ctx, `${result.message}${result.detail ? `\n原因：${result.detail}` : ""}\n${sys.unlockNetworkRetry}`);
        return;
      }
      // v4.0.6 风控硬控：核验失败计入连续失败数，3 次 → 封禁 30 分钟
      const banned = await recordTgApiGateFailAndBan(gateDeps, BigInt(from.id), from.username ?? null);
      await sayText(ctx, banned ? sys.gateBanTriggered : result.message);
      return;
    }
    const persisted = await persistTgApiUnlock(
      gateDeps,
      BigInt(from.id),
      from.username ?? null,
      "captcha",
    );
    if (!persisted) {
      await sayText(ctx, sys.unlockPersistFail);
      return;
    }
    // 解锁成功：清除风控连续失败累计
    await clearTgApiGateBanFails(gateDeps, BigInt(from.id));
    ctx.session.tgapiStarsInvoiceSent = false;
    // 解锁通过 → 直接进入下一步（单条手机号提示；不再发送单独成功消息）
    await beginApplication(ctx, lang);
    console.log(
      `TGAPI bot #${botId} unlocked via captcha: user ${from.id} (${from.username ?? "no username"})`,
    );
  }

  /** 发送星星解锁发票（通用门禁组件共享实现；金额未配置绝不放行） */
  async function sendStarsInvoice(ctx: BotContext, lang: TgApiLang): Promise<void> {
    if (!ctx.chat) return;
    const sys = resolveTgApiSystemTexts(cfg, lang);
    const sent = await sendTgApiStarsInvoice(gateDeps, ctx.api, ctx.chat.id);
    if (sent === "not-configured") {
      await sayText(ctx, sys.starsNotConfigured);
      return;
    }
    ctx.session.tgapiStarsInvoiceSent = true;
    await sayText(ctx, sys.starsInvoiceHint(String(cfg.starsAmount ?? "-")));
  }

  /**
   * /start 欢迎消息（未解锁用户）：图3 文案 + 底部内嵌按钮「🔐 授权认证」。
   * 私聊与群组共用；群组点击按钮由 callback 处理器引导私聊完成。
   * v2.1.16：/start 主路径已升级为 sendTgApiStartMessage（初始消息+管理端内嵌按钮），
   * 本函数保留用于旧消息上的历史按钮与未配置任何按钮时的回落入口。
   */
  async function sendUnlockEntry(ctx: BotContext, lang: TgApiLang): Promise<void> {
    const texts = resolveTgApiTexts(cfg, lang);
    await sayText(ctx, texts.start, {
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: texts.gateButton, callback_data: TGAPI_UNLOCK_CALLBACK }]],
      } satisfies InlineKeyboardMarkup,
    });
  }

  // ---------------------------------------------------------------------------
  // v2.1.16 TGAPI 内置功能（需求2/4/5/8/9）：初始消息 / 创建API / 我的API
  // ---------------------------------------------------------------------------

  /** 按语言取按钮响应文案（tgapi_response：优先用户语言，为空回落另一语言） */
  function responseText(response: MenuTgApiResponse | undefined, lang: TgApiLang): string {
    if (!response) return "";
    const primary = (lang === "zh" ? response.zh : response.en).trim();
    if (primary) return primary;
    return (lang === "zh" ? response.en : response.zh).trim();
  }

  /**
   * /start 初始消息（v2.1.16 需求4，图1）：双语欢迎文案 + 管理端「内嵌按钮配置」
   * 真实渲染的菜单键盘。每次 /start 重新发送一条新的初始消息+内嵌按钮，之前的消息
   * 和内嵌按钮过时失效 —— 发送前先把台账记录的旧消息键盘移除
   *（editMessageReplyMarkup 置空；消息已删/超 Telegram 48h 编辑窗口时失败被忽略，
   * 由 multi-runtime 的菜单按钮过期拦截中间件兜底提示）。管理端未配置任何按钮时
   * 回落「🔐 授权认证」单按钮（保持旧版门禁入口可用，绝不出现无按钮死路）。
   */
  async function sendTgApiStartMessage(ctx: BotContext, lang: TgApiLang): Promise<void> {
    const from = ctx.from;
    if (!from || from.is_bot || !ctx.chat) return;
    const texts = resolveTgApiTexts(cfg, lang);
    const botUser = await getTgApiBotUser(botId, BigInt(from.id));
    // 旧消息过时失效：移除旧键盘（失败场景由 callback 过期拦截兜底）
    if (botUser?.menuMessageId) {
      await ctx.api
        .editMessageReplyMarkup(ctx.chat.id, botUser.menuMessageId, {
          reply_markup: { inline_keyboard: [] },
        })
        .catch((error: unknown) => {
          console.log(
            `TGAPI bot #${botId} outdated keyboard removal skipped: user ${from.id} ` +
              `message ${botUser.menuMessageId}: ${briefError(error)}`,
          );
        });
    }
    let markup: InlineKeyboardMarkup | undefined;
    if (!menuEnabled) {
      // 管理员显式关闭内嵌按钮且未启用自定义键盘时，不能偷偷回落授权按钮。
      markup = undefined;
    } else if (countMenuStats(menuConfig.root).buttons > 0) {
      markup = await renderMenuMarkup(menuConfig, bot, registry);
    } else {
      markup = {
        inline_keyboard: [[{ text: texts.gateButton, callback_data: TGAPI_UNLOCK_CALLBACK }]],
      };
    }
    const sent = await sayText(ctx, texts.start, {
      parse_mode: "HTML",
      ...(markup ? { reply_markup: markup } : {}),
    });
    // 台账记录最新菜单消息 id（下一轮 /start 移除旧键盘 + 过期拦截共同依赖）
    await saveTgApiBotUser({
      botId,
      userId: BigInt(from.id),
      username: from.username ?? undefined,
      menuMessageId: sent?.message_id,
    });
    console.log(
      `TGAPI bot #${botId} start message sent: user ${from.id} ` +
        `menu_message=${sent?.message_id} (old=${botUser?.menuMessageId ?? "none"})`,
    );
  }

  /** 群内点击 TGAPI 功能：引导私聊完成（返回 true = 已引导，调用方结束处理） */
  async function guideTgApiFuncToPrivate(ctx: BotContext, lang: TgApiLang): Promise<boolean> {
    const chatType = ctx.chat?.type;
    if (!chatType) return true;
    if (chatType === "private") return false;
    if (chatType !== "group" && chatType !== "supergroup") return true;
    const username = bot.isInited() ? bot.botInfo.username : (await bot.api.getMe()).username;
    const groupTexts = resolveTgApiTexts(cfg, lang);
    await sayText(ctx, groupTexts.groupStartHint, {
      reply_markup: {
        inline_keyboard: [
          [{ text: groupTexts.openChatButton, url: `https://t.me/${username}` }],
        ],
      } satisfies InlineKeyboardMarkup,
    });
    console.log(
      `TGAPI bot #${botId} func button clicked in ${chatType}: user ${ctx.from?.id ?? "?"} -> DM guidance`,
    );
    return true;
  }

  /**
   * 创建API功能（v2.1.16 需求5/8/9）：
   * 1. 先检测「我的API」是否已创建过（在解锁门禁之前）：已创建 → 提示点击 💎 我的API 查看；
   * 2. 解锁门禁（按钮配置 tgapi_unlock=true 时）：未解锁 → 验证码验证流程（captcha）
   *    / 星星发票（stars），通过后自动调创建API（handleUnlockAttempt / 支付回调内）；
   * 3. 已解锁 → 直接进入创建流程。解锁一次永久有效：任意按钮通过验证后所有按钮不再需要验证。
   */
  async function runCreateApi(
    ctx: BotContext,
    lang: TgApiLang,
    unlockRequired: boolean,
    templates?: { success?: MenuTgApiResponse; fail?: MenuTgApiResponse; relock?: boolean },
  ): Promise<void> {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    const texts = resolveTgApiTexts(cfg, lang);
    // v3.0.7：不再因已有 API 台账拦截；再次申请时门禁层会重新要求解锁，
    // 成功后回读同一 api_id/api_hash，同样算一次成功申请。
    // 1. 解锁门禁（每按钮可选；解锁只允许成功申请一次）—— 唯一门禁提示，不再叠加输入提示
    if (unlockRequired && !(await getTgApiUnlock(botId, BigInt(from.id)))) {
      const sys = resolveTgApiSystemTexts(cfg, lang);
      if (cfg.unlockMode === "captcha") {
        if (texts.unlockPrompt.trim()) await unlockQuestion.replyWithHTML(ctx, htmlEscape(texts.unlockPrompt));
      } else {
        await sendStarsInvoice(ctx, lang);
        await sayText(ctx, sys.starsInvoiceHint(String(cfg.starsAmount ?? "-")));
      }
      return;
    }
    // 3. 已解锁 → 创建API流程（按钮级结果消息模板随会话带入，登录码流程结束时渲染；
    //    relock=true 时成功后消费解锁台账，下次申请必须重新过门禁）
    if (templates?.success) {
      ctx.session.tgapi = { state: "phone", ...ctx.session.tgapi, pendingSuccess: templates.success };
    }
    if (templates?.fail) {
      ctx.session.tgapi = { state: "phone", ...ctx.session.tgapi, pendingFail: templates.fail };
    }
    if (templates?.relock === true) {
      ctx.session.tgapi = { state: "phone", ...ctx.session.tgapi, pendingRelock: true };
    }
    await beginApplication(ctx, lang);
  }

  /**
   * 我的API功能（v4.0.6 回退为直接展示旧台账）：
   * 格式：📱 号码 / 🆔 api_id / 🔑 api_hash 三行；未创建时给出明确引导。
   * 手机号 = 申请时用户手输并通过 Telegram 校验的国际格式号码（tgapi_bot_users
   * 台账，bot_id+user_id 维度隔离，不存在跨用户缓存）；按钮槽位消息
   *（tgapi_success/tgapi_fail）保留，{{phone}}/{{api_id}}/{{api_hash}} 可用。
   */
  async function runMyApi(
    ctx: BotContext,
    lang: TgApiLang,
    templates?: { success?: MenuTgApiResponse; fail?: MenuTgApiResponse },
  ): Promise<void> {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    const botUser = await getTgApiBotUser(botId, BigInt(from.id));
    const templateText = (template: MenuTgApiResponse | undefined): string => {
      const primary = (lang === "zh" ? template?.zh : template?.en)?.trim() ?? "";
      return primary || (lang === "zh" ? template?.en : template?.zh)?.trim() || "";
    };
    if (!botUser?.appId) {
      const failRaw = templates ? templateText(templates.fail) : "";
      await sayText(ctx, renderMenuTemplate(failRaw || resolveTgApiTexts(cfg, lang).myApiEmpty, varsFromContext(ctx)));
      return;
    }
    const vars = {
      ...varsFromContext(ctx),
      phone: botUser.appPhone ?? "-",
      api_id: botUser.appId,
      api_hash: botUser.appHash ?? "-",
    };
    const successRaw = templates ? templateText(templates.success) : "";
    await sayText(ctx, renderMenuTemplate(successRaw || resolveTgApiTexts(cfg, lang).myApiResult, vars));
    console.log(
      `TGAPI bot #${botId} my api delivered: user ${from.id} app_id=${botUser.appId}`,
    );
  }

  // v2.1.16：TGAPI 内置功能执行器（菜单按钮 tgapi_func 点击统一入口，bot-menu 渲染层调用）。
  // 按钮级门禁开关与响应文案随 action 透传；响应消息先发（{{变量}} 按真实上下文渲染），
  // 群内点击一律引导私聊完成（创建/查看 API 都是私聊流程）。
  registry.tgapiFuncRunner = async (ctx, { func, unlock, relock, value, response, success, fail }) => {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    const lang = langOf(ctx as BotContext);
    if (await guideTgApiFuncToPrivate(ctx as BotContext, lang)) return;
    const responseRaw = responseText(response, lang);
    // v4.0.8：客服支持按钮的「发送消息」槽位改为工单欢迎正文覆盖（不再作为独立提示先行发送）
    if (responseRaw && func !== "support") {
      const sent = await sayText(ctx, renderMenuTemplate(responseRaw, varsFromContext(ctx)));
      (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
    }
    if (func === "start") {
      await sendTgApiStartMessage(ctx as BotContext, lang);
      return;
    }
    if (func === "create") {
      // tgapi_relock=true 隐含门禁：「申请成功后需再次解锁」语义 = 每次申请前必须
      // 先过门禁（否则锁定无意义）；修复 relock 单开时门禁永不触发的缺陷。
      await runCreateApi(ctx as BotContext, lang, unlock || relock, { success, fail, relock });
      return;
    }
    if (func === "my") {
      await runMyApi(ctx as BotContext, lang, { success, fail });
      return;
    }
    // v2.2.0 固定指令全量（设置平台/语言/帮助/客服支持/跳过/设置Title/设置Description）
    if (func === "platform") {
      if (value && isValidTgApiPlatformValue(value)) {
        (ctx as BotContext).session.tgapiPlatform = value;
        const label = tgApiPlatformLabels(resolveTgApiTexts(cfg, lang))[value] ?? value;
        const successRaw = responseText(success, lang);
        const sent = await sayText(ctx, renderMenuTemplate(
            successRaw || resolveTgApiTexts(cfg, lang).platformSet,
            {
              ...varsFromContext(ctx),
              platform: label,
            },
          ));
        (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
        return;
      }
      const askMsg = await sayText(ctx, resolveTgApiTexts(cfg, lang).platformHint);
      (ctx as BotContext).session.lastBotMessageId = askMsg?.message_id;
      return;
    }
    if (func === "help") {
      const sent = await sayText(ctx, renderMenuTemplate(
          responseRaw || resolveTgApiTexts(cfg, lang).helpText,
          varsFromContext(ctx),
        ));
      (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
      return;
    }
    if (func === "support") {
      // v4.0.8 客服支持 / 用户反馈（工单）：发送客服支持消息 + 「提交工单」「我的工单」内嵌按钮
      //（按钮级 tgapi_response 非空 = 欢迎正文覆盖；消息标题跟随按钮/指令名称）
      const welcomeOverride = responseRaw
        ? renderMenuTemplate(responseRaw, varsFromContext(ctx))
        : undefined;
      await openSupportMenu(
        ctx as BotContext,
        clickedButtonText(ctx),
        welcomeOverride !== undefined ? { welcome: welcomeOverride } : {},
      );
      return;
    }
    if (func === "settitle") {
      if (!responseRaw) {
        const texts = resolveTgApiTexts(cfg, lang);
        const sent = await sayText(ctx, renderTgApiTextTemplate(texts.askAppTitle, cfg.appTitle), { parse_mode: "HTML" });
        (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
      }
      (ctx as BotContext).session.tgapi = { state: "prefTitle" };
      (ctx as BotContext).session.tgapiPendingSlot = { success, fail };
      return;
    }
    if (func === "setdescription") {
      if (!responseRaw) {
        const texts = resolveTgApiTexts(cfg, lang);
        const sent = await sayText(ctx, renderTgApiTextTemplate(texts.askAppDescription, cfg.appDescription), {
          parse_mode: "HTML",
        });
        (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
      }
      (ctx as BotContext).session.tgapi = { state: "prefDesc" };
      (ctx as BotContext).session.tgapiPendingSlot = { success, fail };
      return;
    }
    if (func === "language") {
      const target = resolveTgApiLanguageValue(value);
      if (target) {
        (ctx as BotContext).session.tgapiLang = target;
        const sent = await sayText(ctx, resolveTgApiSystemTexts(cfg, target).languageHelp(target));
        (ctx as BotContext).session.lastBotMessageId = sent?.message_id;
        console.log(
          `TGAPI bot #${botId} language switched: user ${from.id} -> ${target} (value=${value})`,
        );
        return;
      }
      const warn = await sayText(ctx, resolveTgApiTexts(cfg, lang).languageSwitchFailed);
      (ctx as BotContext).session.lastBotMessageId = warn?.message_id;
      return;
    }
    await sayText(ctx, renderMenuTemplate(resolveTgApiTexts(cfg, lang).unknownFunc, { func }));
    console.warn(`TGAPI bot #${botId} unknown tgapi_func from user ${from.id}: ${func}`);
  };

  // v2.1.16 动态提示消息上的功能按钮（如「已创建 → 💎 我的API」）：与菜单按钮同一执行器
  bot.callbackQuery(new RegExp(`^${TGAPI_FUNC_CALLBACK_PREFIX}(.+)$`), async (ctx) => {
    const func = ctx.match?.[1]?.trim() ?? "";
    const lang = langOf(ctx as BotContext);
    if (!func || !(await guideTgApiFuncToPrivate(ctx as BotContext, lang))) {
      const from = ctx.from;
      if (from && !from.is_bot) {
        if (func === "my") {
          await runMyApi(ctx as BotContext, lang);
        } else if (func === "create") {
          // 已创建检测通过的入口（如重复点击创建API提示）：不再叠加门禁
          await runCreateApi(ctx as BotContext, lang, false);
        } else if (func === "start") {
          await sendTgApiStartMessage(ctx as BotContext, lang);
        } else {
          await sayText(ctx, renderMenuTemplate(resolveTgApiTexts(cfg, lang).unknownFunc, { func }));
        }
      }
    }
    await ctx.answerCallbackQuery().catch(() => undefined);
  });

  // ---------------------------------------------------------------------------
  // 加群申请自动通过（v2.1.16 Bug 修复：TGAPI 分支此前未注册 chat_join_request，
  // 一键部署生成的申请制加群链接点击后机器人完全无反应、无私聊、不自动通过审核）
  // ---------------------------------------------------------------------------
  // TGAPI 申请机器人的群组（一键部署生成的「My Telegram API」申请制群组）不设加群验证：
  // 收到申请即自动通过（与真实 APP 群组加群逻辑一致），门禁在私聊创建API流程中完成。
  // 管理后台「TGAPI申请」弹窗仿真屏的申请加群流程与此一一对应。
  bot.on("chat_join_request", async (ctx) => {
    const joinRequest = ctx.chatJoinRequest;
    if (!joinRequest) return;
    const { from: requestUser, chat } = joinRequest;
    if (!(await shouldAutoApproveTgApiJoinRequest(botId, BigInt(chat.id)))) return;
    const approval = await approveTelegramJoinRequest(BigInt(chat.id), BigInt(requestUser.id), ctx.api);
    console.log(
      `TGAPI bot #${botId} join request: user ${requestUser.id} (${requestUser.username ?? "no username"}) ` +
        `to chat ${chat.id} -> ${approval.success ? "auto-approved" : `failed: ${approval.error ?? "unknown"}`}`,
    );
  });

  /**
   * 开始申请流程（已解锁用户，v2.2.2）：直接进入手机号状态 —— 创建流程不再
   * 收集可选 APP 参数（askAppDetails 已移除，APP 参数用键盘预配置或管理端默认）。
   */
  async function beginApplication(ctx: BotContext, lang: TgApiLang): Promise<void> {
    const texts = resolveTgApiTexts(cfg, lang);
    ctx.session.tgapi = { state: "phone" };
    await sayText(ctx, texts.askPhone, { parse_mode: "HTML" });
  }

  /** /start 入口（对应原 ConversationHandler entry_point + fallback；仅私聊） */
  async function startConversation(ctx: BotContext): Promise<void> {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    const lang = langOf(ctx);
    // v2.1.16（需求4）：/start 启动机器人 = 重新发送一条新的初始消息+内嵌按钮，
    // 之前的消息和内嵌按钮过时失效（旧键盘移除 + 过期拦截见 sendTgApiStartMessage）。
    // 门禁由「创建API」按钮按需触发，不再按解锁状态分流。
    await sendTgApiStartMessage(ctx, lang);
  }


  /** INPUT_PHONE_NUMBER 状态：受理手机号/联系人，请求发送登录码 */
  async function handlePhoneInput(
    ctx: BotContext,
    lang: TgApiLang,
    messageText: string | null,
    contactPhone: string | null,
  ): Promise<void> {
    const from = ctx.from;
    if (!from) return;
    const texts = resolveTgApiTexts(cfg, lang);
    const sys = resolveTgApiSystemTexts(cfg, lang);
    const phone = extractPhoneNumber(
      messageText ?? "",
      ctx.message?.entities,
      contactPhone,
    );
    const attempts = (ctx.session.tgapi?.phoneAttempts ?? 0) + 1;
    const exhaustedText = renderMenuTemplate(texts.phoneFormatExhausted, {
      text: texts.invalidPhoneFormat,
    });
    const notePhoneFailure = async (): Promise<boolean> => {
      ctx.session.tgapi = { ...ctx.session.tgapi, state: "phone", phoneAttempts: attempts };
      if (attempts >= 3) {
        ctx.session.tgapi = undefined;
        // v4.0.9：文案置空 = 不发送（会话状态照常重置）
        if (exhaustedText.trim()) await sayText(ctx, exhaustedText, { parse_mode: "HTML" });
        return false;
      }
      if (texts.invalidPhoneFormat.trim()) {
        await sayText(ctx, texts.invalidPhoneFormat, { parse_mode: "HTML" });
      }
      return false;
    };
    if (!phone) {
      // 本地前置校验失败：不发起任何 API 请求。
      await notePhoneFailure();
      return;
    }
    try {
      const sent = await sendTgApiLoginCode(phone);
      if (sent.alreadyApplied) {
        const a = sent.alreadyApplied;
        await saveTgApiBotUser({
          botId,
          userId: BigInt(from.id),
          appPhone: a.phone,
          appId: a.apiId,
          appHash: a.apiHash,
        });
        await sayText(ctx, buildAlreadyAppliedHTML(a.phone, {
            appId: a.apiId,
            apiHash: a.apiHash,
            testConfiguration: { ip: "", dc: "" },
            productionConfiguration: { ip: "", dc: "" },
          }, resolveTgApiTexts(cfg, lang).appAlreadyApplied), { parse_mode: "HTML" },);
        console.log(
          `TGAPI bot #${botId} already applied credentials delivered: user ${from.id} phone=${phone.slice(0, 6)}****`,
        );
        return;
      }
      ctx.session.tgapi = {
        ...ctx.session.tgapi,
        state: "code",
        phone,
        phoneAttempts: 0,
        randomHash: sent.randomHash,
        transport: sent.transport,
      };
      await sayText(ctx, texts.afterRecvdCode, { parse_mode: "HTML" });
      console.log(
        `TGAPI bot #${botId} login code requested: user ${from.id} phone=${phone.slice(0, 6)}****`,
      );
    } catch (error) {
      console.error(
        `TGAPI bot #${botId} send_password failed: user ${from.id} phone=${phone.slice(0, 6)}****:`,
        error,
      );
      const kind = classifyTgApiFlowError(error);
      if (kind === "phone-invalid") {
        await notePhoneFailure();
        return;
      }
      await sayText(ctx, kind === "busy"
          ? sys.serverBusy
          : kind === "rate-limited"
            ? sys.requestCodeRejected24h
            : sys.requestLoginCodeFail());
    }
  }

  /** INPUT_TG_CODE 状态：受理登录码 → 登录 → 抓取/创建 APP → 结果消息 */
  async function handleCodeInput(ctx: BotContext, lang: TgApiLang, messageText: string): Promise<void> {
    const from = ctx.from;
    const flow = ctx.session.tgapi;
    if (!from) return;
    const texts = resolveTgApiTexts(cfg, lang);
    const sys = resolveTgApiSystemTexts(cfg, lang);
    if (!flow || flow.state !== "code" || !flow.phone || !flow.randomHash) {
      // 会话状态丢失（memory 会话后端在进程重启后清空，与原 GLOBAL_USERS_DICTIONARY 同源）：
      // 明确告知重新开始，绝不静默吞掉
      ctx.session.tgapi = { ...ctx.session.tgapi, state: "phone" };
      await sayText(ctx, sys.sessionLost);
      return;
    }
    // 原实现：先回复进度消息（recieved code. Scarpping web page ...），后续全部 edit
    const progress = await sayText(ctx, texts.beforeSuccLogin);
    // v4.0.9：进度提示文案置空时没有可编辑的进度消息，结果直接以新消息发送
    const editProgress = async (text: string, parseHtml: boolean): Promise<void> => {
      const other = {
        ...(parseHtml ? { parse_mode: "HTML" as const } : {}),
        link_preview_options: { is_disabled: true },
      };
      if (progress) await ctx.api.editMessageText(ctx.chat!.id, progress.message_id, text, other);
      else await sayText(ctx, text, other);
    };

    const codeEntities = ctx.message?.entities ?? ctx.message?.caption_entities;
    const providedCode = extractTgWebLoginCode(messageText, codeEntities);
    // v2.1.8：记录消息来源（是否转发）与提取结果，验证「直接转发服务通知消息可正确提取验证码」
    console.log(
      `TGAPI bot #${botId} login code message received: user ${from.id} forwarded=${ctx.message?.forward_origin ? "yes" : "no"} extracted=${providedCode ? "yes" : "no"}`,
    );
    if (!providedCode) {
      // 原实现：IN_VALID_CODE_PVDED 并回退 INPUT_PHONE_NUMBER（要求重新输手机号）。
      // v4.0.6：回退时立即丢弃缓存的手机号/发码会话（randomHash/transport），
      // 任何结束点都不允许手机号残留。
      await editProgress(texts.invalidCode, true);
      ctx.session.tgapi = { state: "phone" };
      return;
    }

    try {
      const login = await verifyTgApiLoginCode(
        flow.phone,
        flow.randomHash,
        providedCode,
        flow.transport ?? { mode: "direct" },
      );
      if (!login.ok) {
        // v3.0.7：用户侧只回固定中性文案；接口原文只进日志。
        const kind = classifyTgApiFlowError(login.error);
        await editProgress(
          kind === "busy"
            ? sys.serverBusy
            : kind === "rate-limited"
              ? sys.requestCodeRejected24h
              : texts.invalidCode,
          false,
        );
        ctx.session.tgapi = undefined;
        console.log(
          `TGAPI bot #${botId} my.telegram.org login rejected: user ${from.id} kind=${kind} reason=${login.error.slice(0, 120)}`,
        );
        return;
      }

      // APP 参数：键盘「设置Title/设置Description/设置平台」预配置 > 管理端默认；
      // shortname 由 title 派生（my.telegram.org 要求字母开头 5-32 位）
      const prefTitle = ctx.session.tgapiPrefTitle?.trim() ?? "";
      const prefDesc = ctx.session.tgapiPrefDesc?.trim() ?? "";
      const effectiveTitle = prefTitle || cfg.appTitle;
      const effectiveDescription = prefDesc || cfg.appDescription;
      const effectiveShortName = deriveTgApiShortName(effectiveTitle, cfg.appShortName);
      const prefPlatform = ctx.session.tgapiPlatform;
      const platformPool = cfg.appPlatforms.length > 0 ? cfg.appPlatforms : [...TGAPI_APP_PLATFORMS];
      const effectivePlatform =
        prefPlatform && isValidTgApiPlatformValue(prefPlatform)
          ? prefPlatform
          : platformPool[Math.floor(Math.random() * platformPool.length)];

      // 原实现：抓取现有 APP → 无则按参数创建 → 再抓取（stars have failed us 兜底）
      let scraped: TgOrgScrapeResult | null = null;
      let createError = "";
      // 区分「本次新建」（走 create）与「该号码已申请过」（抓取直接命中现有 APP）
      let wasCreated = false;
      try {
        const fetched = await getTgApiApp(login.cookie, login.transport);
        scraped = fetched.result;
      } catch (error) {
        console.error(`TGAPI bot #${botId} first /apps scrape failed: user ${from.id}:`, error);
      }
      if (scraped && !scraped.ok && scraped.appHash) {
        try {
          const created = await createTgApiApp({
            phone: flow.phone,
            stelToken: login.cookie,
            tgAppHash: scraped.appHash,
            appTitle: effectiveTitle,
            appShortName: effectiveShortName,
            appUrl: cfg.appUrl,
            appPlatform: effectivePlatform,
            appDescription: effectiveDescription,
          }, login.transport);
          scraped = created.result;
          wasCreated = true;
          console.log(
            `TGAPI bot #${botId} app created: user ${from.id} title="${effectiveTitle}" ` +
              `shortname=${effectiveShortName} platform=${effectivePlatform} transport=${created.transport.mode}`,
          );
        } catch (error) {
          createError = briefError(error);
          console.error(`TGAPI bot #${botId} /apps/create failed: user ${from.id}:`, error);
          scraped = null;
        }
      }

      if (scraped?.ok && scraped.info) {
        // v2.1.16（需求5）：APP 结果落库（tgapi_bot_users）——「我的API」图2格式展示
        // 与「创建API」门禁前已创建检测的数据源
        await saveTgApiBotUser({
          botId,
          userId: BigInt(from.id),
          appPhone: flow.phone,
          appId: scraped.info.appId,
          appHash: scraped.info.apiHash,
        });
        // 申请成功后需再次解锁（按钮 tgapi_relock=true，经 session.pendingRelock 透传）：
        // 成功后消费解锁台账，下次申请必须重新过门禁；未开启时解锁一次永久有效。
        const unlockConsumed = ctx.session.tgapi?.pendingRelock === true
          ? await consumeTgApiUnlock(botId, BigInt(from.id))
          : false;
        // 唯一成功消息 = 固定四行（首行按「本次新建 / 已申请过」区分）；不附加 footer / 成功模板。
        await editProgress(
          wasCreated
            ? buildAppResultHTML(flow.phone, scraped.info, resolveTgApiTexts(cfg, lang).appResult)
            : buildAlreadyAppliedHTML(
                flow.phone,
                scraped.info,
                resolveTgApiTexts(cfg, lang).appAlreadyApplied,
              ),
          true,
        );
        console.log(
          `TGAPI bot #${botId} app credentials delivered: user ${from.id} app_id=${scraped.info.appId} was_created=${wasCreated} unlock_consumed=${unlockConsumed}`,
        );
      } else {
        const kind = classifyTgApiFlowError(createError);
        await editProgress(
          kind === "busy"
            ? sys.serverBusy
            : kind === "rate-limited"
              ? sys.requestCodeRejected24h
              : texts.erredPage,
          false,
        );
        console.log(
          `TGAPI bot #${botId} app create failed: user ${from.id} kind=${kind} reason=${createError.slice(0, 120)}`,
        );
      }
    } catch (error) {
      console.error(`TGAPI bot #${botId} login/scrape pipeline failed: user ${from.id}:`, error);
      const kind = classifyTgApiFlowError(error);
      await editProgress(
        kind === "rate-limited" ? sys.requestCodeRejected24h : texts.erredPage,
        false,
      );
    }
    // ConversationHandler.END：登录码状态一律终结；门禁解锁已在成功分支消费掉。
    ctx.session.tgapi = undefined;
  }

  // ---------------------------------------------------------------------------
  // 私聊消息处理（v2.2.2 门禁 Router 双路由：locked = 门禁组件 / open = 本函数）
  // TGAPI 机器人是纯私聊工具机器人；群聊消息一律透传/忽略
  // ---------------------------------------------------------------------------

  /** open 路由：已解锁用户的私聊消息（偏好收集/手机号/登录码/无状态重入） */
  async function handleUnlockedPrivateMessage(
    ctx: BotContext,
    messageText: string | null,
    contactPhone: string | null,
  ): Promise<void> {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    const lang = langOf(ctx);
    const flow = ctx.session.tgapi;

    // 设置Title/设置Description 偏好收集（只记录偏好，创建 API 时优先使用）
    if (flow?.state === "prefTitle" || flow?.state === "prefDesc") {
      const sys = resolveTgApiSystemTexts(cfg, lang);
      const input = (messageText ?? "").trim();
      const slot = ctx.session.tgapiPendingSlot;
      ctx.session.tgapi = undefined;
      ctx.session.tgapiPendingSlot = undefined;
      if (flow.state === "prefTitle") {
        if (!input || input.length > APP_TITLE_MAX_LENGTH) {
          await sayText(ctx, sys.titleInvalid);
          return;
        }
        ctx.session.tgapiPrefTitle = input;
        const raw = responseText(slot?.success, lang) || resolveTgApiTexts(cfg, lang).titleSet;
        await sayText(ctx, renderMenuTemplate(raw, { ...varsFromContext(ctx), title: input }));
        return;
      }
      if (!input || input.length > APP_DESCRIPTION_MAX_LENGTH) {
        await sayText(ctx, sys.descriptionInvalid);
        return;
      }
      ctx.session.tgapiPrefDesc = input;
      const raw = responseText(slot?.success, lang) || resolveTgApiTexts(cfg, lang).descriptionSet;
      await sayText(ctx, renderMenuTemplate(raw, { ...varsFromContext(ctx), description: input }));
      return;
    }

    if (messageText && messageText.startsWith("/")) {
      // 命令交给 command 中间件（仅指令菜单弹窗勾选的指令有处理器；
      // /start 已勾选注册时重入语义与原 fallback 一致）
      return;
    }

    if (!flow?.state) {
      // 原 ConversationHandler：无状态时的输入被忽略；
      // 这里给出明确重入（等价 /start 的 fallback 语义，避免机器人看起来"没反应"）
      await beginApplication(ctx, lang);
      return;
    }
    if (flow.state === "phone") {
      await handlePhoneInput(ctx, lang, messageText, contactPhone);
      return;
    }
    if (flow.state === "code" && messageText) {
      await handleCodeInput(ctx, lang, messageText);
    }
  }

  // ---------------------------------------------------------------------------
  // 中间件装配（顺序：问题插件 → 门禁 Router → 授权认证 callback → 指令 → 支付）
  // ---------------------------------------------------------------------------

  bot.use(unlockQuestion.middleware());

  // 通用门禁 Router（tgapi-gate.ts 组件）：locked 路由 = 门禁全部行为（captcha 输码
  // 真实外部核验 / stars 发票与支付等待），open 路由 = 已解锁业务处理；指令与支付
  // 类更新透传下游（路由函数返回 undefined）。force-reply 回复由上方问题插件先行消费。
  bot.use(
    createTgApiGateRouter({
      deps: gateDeps,
      langOf,
      sendCaptchaPrompt: async (ctx, lang) => {
        // 唯一门禁提示（v2.2.2：不再叠加「请在下方的输入框进行输入」输入提示）
        const texts = resolveTgApiTexts(cfg, lang);
        if (texts.unlockPrompt.trim()) await unlockQuestion.replyWithHTML(ctx, htmlEscape(texts.unlockPrompt));
      },
      onCaptchaAttempt: (ctx, lang, code) => handleUnlockAttempt(ctx, lang, code),
      onOpen: (ctx, messageText, contactPhone) =>
        handleUnlockedPrivateMessage(ctx, messageText, contactPhone),
    }),
  );

  // 「🔐 授权认证」内嵌按钮：私聊 force-reply 要求在输入框输入验证码；
  // 群组引导私聊完成（验证码绝不在群里输入，避免泄露给群成员）
  bot.callbackQuery(TGAPI_UNLOCK_CALLBACK, async (ctx) => {
    const lang = langOf(ctx);
    const texts = resolveTgApiTexts(cfg, lang);
    const sys = resolveTgApiSystemTexts(cfg, lang);
    const from = ctx.from;
    const chatType = ctx.chat?.type;
    // 已解锁用户点历史按钮：不重复核验（解锁一次永久有效）
    if (from && !from.is_bot && (await getTgApiUnlock(botId, BigInt(from.id)))) {
      await ctx.answerCallbackQuery({ text: texts.alreadyAuthorized });
      if (chatType === "private") await beginApplication(ctx, lang);
      return;
    }
    await ctx.answerCallbackQuery();
    if (chatType === "private") {
      if (cfg.unlockMode === "captcha") {
        // 点击后发送唯一门禁提示（StatelessQuestion force-reply，要求在输入框输入验证码）
        if (texts.unlockPrompt.trim()) await unlockQuestion.replyWithHTML(ctx, htmlEscape(texts.unlockPrompt));
      } else {
        await sendStarsInvoice(ctx, lang);
        await sayText(ctx, sys.starsInvoiceHint(String(cfg.starsAmount ?? "-")));
      }
      return;
    }
    if (chatType !== "group" && chatType !== "supergroup") return;
    const username = bot.isInited() ? bot.botInfo.username : (await bot.api.getMe()).username;
    await sayText(ctx, texts.gateGroupHint, {
      reply_markup: {
        inline_keyboard: [[{ text: texts.gatePrivateButton, url: `https://t.me/${username}` }]],
      } satisfies InlineKeyboardMarkup,
    });
    console.log(
      `TGAPI bot #${botId} unlock button clicked in ${chatType}: user ${from?.id ?? "?"} -> DM guidance`,
    );
  });

  // ---------------------------------------------------------------------------
  // 指令注册（唯一来源：机器人管理页「⌨️ 指令菜单」弹窗勾选，bots.config.commandIds；
  // 勾选清单与同步任务已在函数开头与自定义键盘模式共用，见 selectedItems / myCommands）
  // ---------------------------------------------------------------------------

  // 内置指令：注册勾选项（/start 除外 —— TGAPI 的 /start 在下方按勾选单独注册，
  // 执行 TGAPI 启动语义而非通用欢迎指令，避免同一 /start 双响应）。
  // registerBuiltinCommandHandlers 同步填充菜单「执行指令」按钮注册表（真实处理器，
  // adminOnly 闭包自校验防越权）并注册 bot.command（手输 /指令 同源）。
  const selectedBuiltin = selectedItems
    .filter((item) => item.type === "builtin" && item.name !== "start")
    .map((item) => ({ name: item.name, intro: item.intro, description: item.description }));
  registerBuiltinCommandHandlers(bot, selectedBuiltin, registry);

  // /start（v2.1.14）：唯一启动指令，必须自行配置 —— 绝不硬编码注册。仅当管理员在
  // 「⌨️ 指令菜单」弹窗勾选指令库 /start 条目（bots.config.commandIds 包含其 id）时，
  // 此处才注册响应（TGAPI 启动语义：私聊 = 启动申请流程/门禁欢迎；群组 = 欢迎+
  // 授权认证按钮引导私聊）；未勾选 = 不注册、不响应。同步填充菜单「执行指令」
  // 按钮注册表：按钮指向 /start 时点击与手输完全同源。
  const startSelected = selectedItems.some(
    (item) => item.type === "builtin" && item.name === "start",
  );
  if (startSelected) {
    const startRunner: MenuCommandRunner = async (ctx) => {
      const chatType = ctx.chat?.type;
      if (chatType === "private") {
        await startConversation(ctx as BotContext);
        return;
      }
      if (chatType === "group" || chatType === "supergroup") {
        // v2.1.16：群组 /start 同样发送初始消息+内嵌按钮（图1），按钮点击后在群内引导私聊完成
        await sendTgApiStartMessage(ctx as BotContext, langOf(ctx as BotContext));
      }
    };
    // grammY 原生支持定向指令：群内 /start@本机器人 才匹配，/start@其他机器人 不响应
    bot.command("start", (ctx) => startRunner(ctx));
    registry.runners.set("start", startRunner);
  }

  // 自定义指令：仅注册勾选启用项 ——
  // 1) /xxx 手输响应（CommandGroup，宽松匹配 + 定向指令支持，群内 /xxx@本机器人 同样可用）；
  // 2) 填充菜单「执行指令」按钮注册表 —— 按钮点击与手输 /指令 完全同源
  const customItems = selectedItems.filter((item) => item.type === "custom");
  for (const item of customItems) {
    const intro = item.intro || item.description;
    const commandName = item.name;
    // v2.1.13 群组私有指令：非绑定群组内不执行（含菜单按钮点击同一运行器）
    const runner: MenuCommandRunner = scopeCommandRunnerToGroup(
      item.groupId,
      commandName,
      async (ctx) => {
        // v4.0.8 /support = 客服支持 / 用户反馈入口（工单），与按钮交互同源
        if (commandName === SUPPORT_COMMAND_NAME) {
          await openSupportMenu(ctx as BotContext, "");
          return;
        }
        await sayText(ctx, `⌨️ /${commandName}\n\n${intro}`);
      },
    );
    registry.runners.set(commandName, runner);
  }
  if (customItems.length > 0) {
    const group = new CommandGroup({
      matchOnlyAtStart: false,
      targetedCommands: "optional",
    });
    for (const item of customItems) {
      const commandName = item.name;
      group.command(commandName, item.description, async (ctx) => {
        const runner = registry.runners.get(commandName);
        if (runner) {
          await runner(ctx);
          return;
        }
        await sayText(ctx, `⌨️ /${commandName}\n\n${item.intro || item.description}`);
      });
    }
    bot.use(group);
  }
  console.log(
    `TGAPI bot #${botId} commands registered (menu selection only): builtin=[${selectedBuiltin.map((item) => item.name).join(", ") || "none"}]${startSelected ? " +start" : ""} custom=[${customItems.map((item) => item.name).join(", ") || "none"}]`,
  );

  // 私聊文本/联系人消息已由上方门禁 Router 双路由统一受理（locked = 门禁 / open =
  // handleUnlockedPrivateMessage），此处不再重复注册消息处理器（避免双响应）。

  // Telegram Stars 支付链路：预结单放行 + 支付成功落库解锁
  bot.on("pre_checkout_query", async (ctx) => {
    const payload = ctx.preCheckoutQuery.invoice_payload;
    if (!payload.startsWith(UNLOCK_PAYLOAD_PREFIX)) {
      await ctx.answerPreCheckoutQuery(false, {
        error_message: resolveTgApiTexts(cfg, langOf(ctx as BotContext)).paymentInvalid,
      });
      return;
    }
    await ctx.answerPreCheckoutQuery(true);
  });

  bot.on("message:successful_payment", async (ctx) => {
    if (ctx.chat?.type !== "private") return;
    const from = ctx.from;
    const payment = ctx.message.successful_payment;
    if (!from || from.is_bot || !payment) return;
    if (!payment.invoice_payload.startsWith(UNLOCK_PAYLOAD_PREFIX)) return;
    const lang = langOf(ctx);
    // 解锁落库 + 回读校验（通用门禁组件共享实现；回读失败绝不发送成功语义）
    const persisted = await persistTgApiUnlock(
      gateDeps,
      BigInt(from.id),
      from.username ?? null,
      "stars",
    );
    if (!persisted) {
      await sayText(ctx, resolveTgApiSystemTexts(cfg, lang).unlockPersistFail);
      return;
    }
    ctx.session.tgapiStarsInvoiceSent = false;
    // 支付成功 → 直接进入下一步（单条手机号提示；不再发送单独成功消息）
    await beginApplication(ctx, lang);
    console.log(
      `TGAPI bot #${botId} unlocked via stars: user ${from.id} paid ${payment.total_amount} XTR (${payment.telegram_payment_charge_id})`,
    );
  });

  // 指令同步任务：仅勾选指令写入 Telegram 指令菜单（syncCommands 见函数开头）
  return syncCommands;
}
