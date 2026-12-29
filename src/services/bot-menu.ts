import { Api, Bot, Context } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { Menu } from "@grammyjs/menu";
import type { BotContext } from "@/bot/context";
import {
  countMenuStats,
  hasInlineButtons,
  isHttpUrl,
  isValidTgApiMenuFunc,
  localizedButtonText,
  MENU_MAX_BUTTONS_PER_ROW,
  MENU_MAX_BUTTONS_TOTAL,
  MENU_MAX_DEPTH,
  MENU_MAX_ROWS,
  normalizeReplyContent,
  renderMenuTemplate,
  varsFromContext,
  type BotMenuConfig,
  type MenuButton,
  type MenuMessageContent,
  type MenuNode,
  type MenuTgApiResponse,
} from "@/services/menu-config";
import type { CustomKeyboardButton, CustomKeyboardConfig, CustomKeyboardRow } from "@/services/custom-keyboard";
import { startMenuVerifyFlow } from "@/bot/handlers/menu-verify";
import { botText, replyText } from "@/bot/handlers/i18n";
import { BOT_DEFAULT_LOCALE, createBotTextResolver } from "@/services/bot-messages";

/** v4.0.9：没有机器人配置上下文的发送点（管理端直发消息）使用注册表的默认中文文案 */
const DEFAULT_TEXT_RESOLVER = createBotTextResolver({ texts: {}, textsI18n: {} }, BOT_DEFAULT_LOCALE);

export * from "@/services/menu-config";

/**
 * 消息内嵌按钮菜单（v1.1.1）：100% 基于 grammY 官方菜单插件 @grammyjs/menu。
 *
 * 插件为 grammY 官方生产验证方案（https://grammy.dev/plugins/menu ，
 * GitHub grammyjs/menu，grammY 核心团队维护）：
 *
 * - 机器人运行时 installBotMenu → bot.use(menu)：callback_query 路由、子菜单
 *   导航（ctx.menu.nav/back）、过期键盘自动检测与恢复、自动应答 callback_query
 *   全部由官方插件中间件处理，不再有任何自研回调路由；
 * - 管理后台「同步到群组」在 update 管道之外直发消息，此时使用官方公开 API
 *   menu.render(ctx)（grammy.dev/ref/menu/menu 文档方法）把菜单渲染为普通
 *   InlineKeyboardMarkup —— 序列化仍由插件自身代码完成，键盘内回调数据与
 *   插件中间件的解码格式天然一致。
 *
 * 子菜单 id 采用结构性生成（父id.行.列），不含用户输入、不含 "/"，
 * 与插件 callback_data 的 "/" 分割格式完全兼容。
 */

/** 根菜单节点 id */
export const MENU_ROOT_ID = "tg:root";

/**
 * v4.0.8「发送一条消息」附加的消息内嵌按钮菜单 id 前缀（后接构建序号）。
 * 独立前缀使其与主菜单/子菜单 id（tg:root.行.列）可区分：TGAPI 机器人的
 * 「旧初始消息按钮过时失效」拦截按 menuMessageId 比对，只针对初始消息上的
 * 主菜单按钮，附加在回复消息上的按钮不参与该比对。
 */
export const REPLY_MENU_PREFIX = "tg:reply:";

/** 自定义键盘按钮「发送一条消息」附加的内嵌按钮菜单 id 前缀（后接键盘树遍历序号） */
export const KEYBOARD_REPLY_MENU_PREFIX = "tg:kbreply:";

/** 该菜单 id 是否为「发送一条消息」附加内嵌按钮的根（其内按钮动作完成后不向上级菜单返回） */
function isAttachedRootMenuId(menuId: string): boolean {
  for (const prefix of [REPLY_MENU_PREFIX, KEYBOARD_REPLY_MENU_PREFIX]) {
    if (menuId.startsWith(prefix) && !menuId.slice(prefix.length).includes(".")) return true;
  }
  return false;
}

/**
 * 官方 Menu 子类：render 在插件类型层声明为 protected（仅限类内渲染），
 * 本子类在同一继承体系内合法开放给管理后台的 update 管道外渲染使用。
 */
class TGuardMenu extends Menu<Context> {
  renderMarkup(ctx: Context): Promise<InlineKeyboardButton[][]> {
    return this.render(ctx);
  }
}

/** 子菜单节点 id：父id.行索引.列索引（结构性唯一，跨重启稳定） */
function childMenuId(parentId: string, rowIndex: number, colIndex: number): string {
  return `${parentId}.${rowIndex}.${colIndex}`;
}

/**
 * 菜单指令运行器注册表（v2.1.10）：「执行指令」按钮（action.type="command"）
 * 点击时按指令名查表真实执行 —— 运行实例在注册能力阶段把该机器人可用的
 * 指令（内置 + 自定义）填入注册表，与指令库启用状态实时一致。
 * 签名取 Context（菜单插件/CommandGroup 回调的上下文类型）；需要会话的指令
 * 在各自模块内窄化（运行实例的会话中间件先于菜单/指令安装，运行时必然携带）。
 */
export type MenuCommandRunner = (ctx: Context) => Promise<void>;

export interface MenuCommandRegistry {
  runners: Map<string, MenuCommandRunner>;
  /**
   * TGAPI 内置功能执行器（v2.1.16）：菜单按钮 action.type="tgapi_func" 点击时调用，
   * 由 TGAPI 申请机器人在能力注册阶段注入（10 个固定指令统一入口）。
   * 按钮级配置（unlock 门禁开关 / value 平台值 / response 响应文案 /
   * success/fail 结果消息）随 action 原样透传，门禁检测与已创建检测都在执行器内完成。
   * 未注入时点击回复明确提示。
   */
  tgapiFuncRunner?: (
    ctx: Context,
    action: {
      func: string;
      unlock: boolean;
      /** 申请成功后需再次解锁（与 unlock 互斥）：成功后消费解锁台账 */
      relock: boolean;
      value?: string;
      response?: MenuTgApiResponse;
      success?: MenuTgApiResponse;
      fail?: MenuTgApiResponse;
    },
  ) => Promise<void>;
}

export function createMenuCommandRegistry(): MenuCommandRegistry {
  return { runners: new Map() };
}

/**
 * 群组私有指令运行器包装（v2.1.13）：自定义指令归属 group_settings.chat_id 时，
 * 注册仍是机器人级（Telegram 指令注册无群组维度），但真实执行仅限绑定群组内；
 * 其他聊天（私聊/其他群组/菜单按钮点击）统一给出明确归属提示，避免与全局指令混淆。
 * groupId 为 null（全局/机器人私有）时原样返回运行器，零额外开销。
 */
export function scopeCommandRunnerToGroup(
  groupId: bigint | null,
  commandName: string,
  runner: MenuCommandRunner,
): MenuCommandRunner {
  if (groupId === null) return runner;
  const boundChatId = Number(groupId);
  return async (ctx) => {
    if (ctx.chat?.id === boundChatId) {
      await runner(ctx);
      return;
    }
    await replyText(ctx as unknown as BotContext, "kb_command_private_only", { command: commandName, chat_id: String(boundChatId) });
  };
}

function appendButton(
  menu: TGuardMenu,
  button: MenuButton,
  parentId: string,
  registry?: MenuCommandRegistry,
  gate?: { botId: bigint; panelRequired: boolean },
  /** v4.0.8 该按钮「发送一条消息」附加内嵌按钮对应的已注册菜单 id（无附加 = undefined） */
  replyMenuId?: string,
): void {
  const action = button.action;
  // v4.0.9 i18n：按钮文案在渲染/点击时按用户语言取值（中文 = text，其他语言 = textI18n）
  const label = (ctx: Context) => localizedButtonText((ctx as unknown as BotContext).locale, button);
  // v4.0.8 附加内嵌按钮的根菜单视同根菜单：其内按钮动作完成后不向上级（回复按钮所在菜单）返回
  const treatAsRoot = parentId === MENU_ROOT_ID || isAttachedRootMenuId(parentId);
  // v2.3 门禁前置（功能配置面板开关 或 按钮级 gateRequired）：未解锁点击 → 私聊解锁挑战。
  // 导航类按钮（子菜单/返回）与 Telegram 原生按钮（url/webApp/switchInline）不拦截 ——
  // 原生按钮点击由 Telegram 客户端直接处理，机器人无法介入（如实限制，不做假拦截）。
  const usesTgApiGate = action.type === "tgapi_func";
  const gateRequired =
    gate !== undefined &&
    (gate.panelRequired ||
      action.gateRequired === true ||
      (!usesTgApiGate && (action.tgapi_unlock === true || action.tgapi_relock === true)));
  // 按钮「清除上一条消息」+「点击后返回上一级」统一附加层：
  // 清除 = 动作执行前 deleteMessage 上一条机器人消息（删除失败记录日志不阻断）；
  // 返回 = 动作完成后原消息内嵌按钮直接切回父菜单（@grammyjs/menu ctx.menu.back，不发送新消息）。
  const withActionExtras = (handler: (ctx: Context) => void | Promise<void>): (ctx: Context) => Promise<void> => {
    return async (ctx) => {
      const botCtx = ctx as unknown as BotContext;
      if (action.clearPreviousMessage === true && botCtx.session?.lastBotMessageId && ctx.chat?.id) {
        const lastId = botCtx.session.lastBotMessageId;
        await ctx.api
          .deleteMessage(ctx.chat.id, lastId)
          .then(() => {
            botCtx.session.lastBotMessageId = undefined;
          })
          .catch((error: unknown) => {
            console.warn(`[menu] clearPreviousMessage deleteMessage ${lastId} failed:`, error);
          });
      }
      await handler(ctx);
      if (action.backAfterAction !== false && !treatAsRoot) {
        (ctx as unknown as { menu?: { back: () => void } }).menu?.back();
      }
    };
  };
  const withGate = (handler: (ctx: Context) => void | Promise<void>): (ctx: Context) => Promise<void> => {
    if (!gateRequired) {
      return withActionExtras(handler);
    }
    return async (ctx) => {
      const { ensureGateUnlocked } = await import("@/bot/composers/gate");
      const { consumeTgApiUnlock, getBot } = await import("@/database/operations");
      const { parseBotFeatureConfig } = await import("@/services/bot-feature-config");
      const botRow = await getBot(gate.botId);
      if (!botRow) {
        await replyText(ctx as unknown as BotContext, "kb_config_read_failed");
        return;
      }
      const feature = parseBotFeatureConfig(botRow.config, false);
      const ok = await ensureGateUnlocked(gate.botId, feature, ctx as unknown as BotContext);
      if (!ok) return;
      await withActionExtras(handler)(ctx);
      if (action.tgapi_relock === true && ctx.from) {
        const consumed = await consumeTgApiUnlock(gate.botId, BigInt(ctx.from.id));
        if (!consumed) {
          console.warn(`[gate] bot #${gate.botId} button relock consumption found no active unlock for user ${ctx.from.id}`);
        }
      }
    };
  };
  switch (action.type) {
    case "url": {
      const url = action.url?.trim() ?? "";
      if (isHttpUrl(url)) {
        menu.url(label, url);
        return;
      }
      menu.text(label, (ctx) => replyText(ctx as unknown as BotContext, "kb_url_invalid"));
      return;
    }
    case "web_app": {
      const url = action.url?.trim() ?? "";
      if (isHttpUrl(url)) {
        menu.webApp(label, url);
        return;
      }
      menu.text(label, (ctx) => replyText(ctx as unknown as BotContext, "kb_button_unavailable"));
      return;
    }
    case "switch_inline": {
      menu.switchInline(label, action.switch_query ?? "");
      return;
    }
    case "switch_inline_current": {
      menu.switchInlineCurrent(label, action.switch_query ?? "");
      return;
    }
    case "submenu": {
      // 完整子菜单在 buildNodeMenu 中统一处理（先加按钮、后 register，见其注释）
      if (!button.submenu) {
        menu.text(label, (ctx) => replyText(ctx as unknown as BotContext, "kb_submenu_missing"));
      }
      return;
    }
    case "command": {
      // v2.1.10：点击等同用户发送 /指令 —— 按指令名查注册表真实执行；
      // 注册表由运行实例在能力注册阶段填充（内置 + 已启用自定义指令）
      const commandName = (action.target ?? "").trim().replace(/^\//, "");
      menu.text(label, withGate(async (ctx) => {
        const runner = registry?.runners.get(commandName);
        if (runner) {
          await runner(ctx);
          return;
        }
        const bctx = ctx as unknown as BotContext;
        await replyText(bctx, "kb_command_unavailable", {
          command: commandName || botText(bctx, "kb_command_unspecified"),
        });
      }));
      return;
    }
    case "tgapi_func": {
      // v2.1.16：TGAPI 内置功能按钮（启动/创建API/我的API）—— 执行器由 TGAPI 实例
      // 注入 registry.tgapiFuncRunner；按钮级门禁/响应/结果消息配置随 action 透传，
      // 过期拦截/门禁检测/已创建检测全部在执行器内完成。
      const func = (action.tgapi_func ?? "").trim();
      const unlock = action.tgapi_unlock === true;
      const relock = action.tgapi_relock === true;
      const value = action.tgapi_value ?? "";
      const response = action.tgapi_response;
      const success = action.tgapi_success;
      const fail = action.tgapi_fail;
      menu.text(label, withGate(async (ctx) => {
        if (!func || !registry?.tgapiFuncRunner) {
          await replyText(ctx as unknown as BotContext, "kb_tgapi_only");
          return;
        }
        await registry.tgapiFuncRunner(ctx, { func, unlock, relock, value, response, success, fail });
      }));
      return;
    }
    case "back": {
      // 子菜单内：官方 back 导航到父菜单；根菜单（及附加内嵌按钮的根）没有父级，给出确定提示
      if (!treatAsRoot) {
        menu.back(label);
        return;
      }
      menu.text(label, (ctx) => replyText(ctx as unknown as BotContext, "kb_back_at_root"));
      return;
    }
    case "verify": {
      // v2.1.12：外部验证 API 按钮 —— 与群组外部 API 验证同一机制（复用验证方式库）。
      // 点击后 force-reply 要求在输入框回复验证码，verifyCodeExternally 真实核验，
      // 提示/成功/失败文案可自定义（menu-verify.ts 全链路处理）。
      const verify = action.verify;
      if (!verify?.method_id) {
        menu.text(label, (ctx) => replyText(ctx as unknown as BotContext, "mv_unavailable"));
        return;
      }
      menu.text(label, (ctx) =>
        // 菜单插件回调 ctx 为 Context & MenuFlavor 交叉类型；运行实例的会话中间件
        // 先于菜单安装，真实回调必然携带 session —— 类型层面经 unknown 收窄
        startMenuVerifyFlow(ctx as unknown as BotContext, verify),
      );
      return;
    }
    case "support": {
      // v4.0.8 客服支持 / 用户反馈（工单）：发送客服支持消息（附「提交工单」「我的工单」内嵌按钮），
      // 后续提交/列表/详情由 handlers/support.ts 的原生回调与输入处理器承接
      menu.text(button.text, withGate(async (ctx) => {
        const { clickedButtonText, openSupportMenu } = await import("@/bot/handlers/support");
        await openSupportMenu(ctx as unknown as BotContext, clickedButtonText(ctx) || localizedButtonText((ctx as unknown as BotContext).locale, button));
      }));
      return;
    }
    case "reply":
    default: {
      menu.text(label, withGate(async (ctx) => {
        // v4.0.8：附加了消息内嵌按钮时，按钮发出的这一条消息底部携带该内嵌按钮菜单
        // （菜单已随菜单树注册，经 @grammyjs/menu 的 reply_markup 渲染器真实渲染）
        const replyMarkup = replyMenuId ? menu.at(replyMenuId) : undefined;
        const msgId = await sendContent(ctx, normalizeReplyContent(action), replyMarkup ? { replyMarkup } : {});
        if (msgId) {
          (ctx as unknown as BotContext).session.lastBotMessageId = msgId;
        }
      }));
      return;
    }
  }
}

function buildNodeMenu(
  node: MenuNode,
  nodeId: string,
  registry?: MenuCommandRegistry,
  gate?: { botId: bigint; panelRequired: boolean },
  /** v4.0.8 附加内嵌按钮菜单的构建序号（同一棵菜单树内唯一） */
  seq: { reply: number } = { reply: 0 },
): TGuardMenu {
  const menu = new TGuardMenu(nodeId);
  const children: TGuardMenu[] = [];
  // v4.0.9 i18n：子菜单导航按钮文案按用户语言取值
  const localizedLabel = (button: MenuButton) => (ctx: Context) =>
    localizedButtonText((ctx as unknown as BotContext).locale, button);
  let firstRow = true;
  node.rows.forEach((row, rowIndex) => {
    if (!firstRow) menu.row();
    firstRow = false;
    row.buttons.forEach((button, colIndex) => {
      if (button.action.type === "submenu" && button.submenu) {
        // 官方插件顺序约束：register() 会 freeze 当前菜单（此后任何按钮都不能再加），
        // 因此必须先把本节点全部按钮（含 submenu 导航按钮）加完，最后统一 register 子菜单；
        // 子菜单内部同理递归构建完毕后才被 register
        const childId = childMenuId(nodeId, rowIndex, colIndex);
        children.push(buildNodeMenu(button.submenu, childId, registry, gate, seq));
        menu.submenu(localizedLabel(button), childId);
        return;
      }
      if (hasInlineButtons(button.action) && button.action.inlineButtons) {
        // v4.0.8 「发送一条消息」附加的内嵌按钮：作为子菜单注册进同一棵菜单树
        // （点击其按钮由官方插件按菜单 id 路由），消息发送时经 reply_markup 携带
        const childId = `${REPLY_MENU_PREFIX}${seq.reply++}`;
        children.push(buildNodeMenu(button.action.inlineButtons, childId, registry, gate, seq));
        appendButton(menu, button, nodeId, registry, gate, childId);
        return;
      }
      appendButton(menu, button, nodeId, registry, gate);
    });
  });
  if (children.length > 0) menu.register(children);
  return menu;
}

/**
 * v4.0.8 自定义键盘配置中全部「发送一条消息 + 附加内嵌按钮」的按钮：
 * 按键盘树遍历顺序编号（与 KEYBOARD_REPLY_MENU_PREFIX 菜单 id 一一对应），
 * 运行时按同一遍历顺序取回已注册菜单。
 */
export function collectKeyboardReplyButtons(
  config: CustomKeyboardConfig | null | undefined,
): { button: CustomKeyboardButton; menuId: string }[] {
  const result: { button: CustomKeyboardButton; menuId: string }[] = [];
  if (!config) return result;
  const visit = (rows: CustomKeyboardRow[]): void => {
    for (const row of rows) {
      for (const button of row.buttons) {
        if (button.action?.type === "reply" && hasInlineButtons(button.action)) {
          result.push({ button, menuId: `${KEYBOARD_REPLY_MENU_PREFIX}${result.length}` });
        }
        if (button.submenu) visit(button.submenu.rows);
      }
    }
  };
  visit(config.root.rows);
  return result;
}

/** 由菜单配置构建官方 @grammyjs/menu 实例树（根 id 固定为 tg:root） */
export function buildBotMenu(
  config: BotMenuConfig,
  registry?: MenuCommandRegistry,
  gate?: { botId: bigint; panelRequired: boolean },
  /** v4.0.8 自定义键盘按钮附加的内嵌按钮节点（随根菜单一并注册，使其按钮可被路由） */
  keyboardReplyNodes: MenuNode[] = [],
): TGuardMenu {
  const seq = { reply: 0 };
  const menu = buildNodeMenu(config.root, MENU_ROOT_ID, registry, gate, seq);
  if (keyboardReplyNodes.length > 0) {
    menu.register(
      keyboardReplyNodes.map((node, index) =>
        buildNodeMenu(node, `${KEYBOARD_REPLY_MENU_PREFIX}${index}`, registry, gate, seq),
      ),
    );
  }
  return menu;
}

/**
 * 在机器人实例上安装官方菜单插件（回调路由全部由插件处理）。
 * 每个机器人实例独立构建自己的 Menu 树，无共享状态。
 * registry（v2.1.10）：「执行指令」按钮的指令运行器注册表（可选）。
 */
export function installBotMenu(
  bot: Bot<BotContext>,
  config: BotMenuConfig,
  registry?: MenuCommandRegistry,
  gate?: { botId: bigint; panelRequired: boolean },
  keyboardReplyNodes?: MenuNode[],
): TGuardMenu {
  const menu = buildBotMenu(config, registry, gate, keyboardReplyNodes);
  bot.use(menu);
  return menu;
}

/**
 * 把菜单配置渲染为普通 InlineKeyboardMarkup（官方 menu.render(ctx)）。
 * 管理后台在 update 管道之外直发消息时使用；优先用运行实例已缓存的
 * botInfo，实例尚未初始化时补一次 getMe（真实的机器人身份）。
 *
 * v2.1.1 修复「同步失败：Bot information unavailable!」：grammY 的 bot.botInfo
 * 是 getter —— 实例未 init() 时访问直接抛错（而不是返回 undefined），
 * 旧写法 `bot.botInfo ?? (await bot.api.getMe())` 的兜底分支永远走不到。
 * 必须先用 isInited() 显式判定（与 webhook 路由同款），未初始化时走 getMe。
 */
export async function renderMenuMarkup(
  config: BotMenuConfig,
  bot: Bot<BotContext>,
  registry?: MenuCommandRegistry,
): Promise<InlineKeyboardMarkup> {
  const menu = buildBotMenu(config, registry);
  const me = bot.isInited() ? bot.botInfo : await bot.api.getMe();
  const ctx = new Context({ update_id: 0 }, bot.api, me);
  return { inline_keyboard: await menu.renderMarkup(ctx) };
}

/**
 * 发送按钮回复内容；返回最后一条消息 id（记录到 session.lastBotMessageId 供「清除上一条消息」使用）。
 * v4.0.8 options.replyMarkup：附在该条消息底部的消息内嵌按钮（@grammyjs/menu Menu 实例，
 * 经插件 reply_markup 渲染器真实渲染）；相册消息无法携带内嵌按钮，按初始消息同一规则
 * 在相册后补发一条携带按钮的消息。
 */
async function sendContent(
  ctx: Context,
  content: MenuMessageContent,
  options: { replyMarkup?: Menu<Context> } = {},
): Promise<number | undefined> {
  if (!ctx.chat) return undefined;
  const chatId = ctx.chat.id;
  const replyMarkup = options.replyMarkup;
  if (content.type === "photo" && isHttpUrl(content.mediaUrl)) {
    const sent = await ctx.api.sendPhoto(chatId, content.mediaUrl, {
      caption: renderMenuTemplate(content.text, varsFromContext(ctx)) || undefined,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return sent.message_id;
  }
  if (content.type === "video" && isHttpUrl(content.mediaUrl)) {
    const sent = await ctx.api.sendVideo(chatId, content.mediaUrl, {
      caption: renderMenuTemplate(content.text, varsFromContext(ctx)) || undefined,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return sent.message_id;
  }
  if (content.type === "media_group" && content.items.length > 0) {
    const sent = await ctx.api.sendMediaGroup(
      chatId,
      content.items.map((item) => ({
        type: item.type,
        media: item.url,
        caption: renderMenuTemplate(item.caption, varsFromContext(ctx)) || undefined,
      })),
    );
    if (replyMarkup) {
      const keyboardMessage = await ctx.reply(botText(ctx as unknown as BotContext, "kb_album_buttons_hint"), { reply_markup: replyMarkup });
      return keyboardMessage.message_id;
    }
    return sent.at(-1)?.message_id;
  }
  const text = renderMenuTemplate(content.text, varsFromContext(ctx));
  // v2.1.14：文案为空时不发送空消息（保存时 validateMenuConfig 已拦截空文案，此处兜运行时旧数据）
  if (!text.trim()) return undefined;
  const sent = await ctx.reply(text, replyMarkup ? { reply_markup: replyMarkup } : undefined);
  return sent.message_id;
}

export function validateMenuConfig(config: BotMenuConfig): MenuValidationResult {
  const stats = countMenuStats(config.root);
  if (stats.buttons === 0) {
    return { ok: false, reason: "主菜单至少需要一个按钮" };
  }
  if (stats.buttons > MENU_MAX_BUTTONS_TOTAL) {
    return { ok: false, reason: `按钮总数不能超过 ${MENU_MAX_BUTTONS_TOTAL} 个` };
  }
  if (stats.depth > MENU_MAX_DEPTH) {
    return { ok: false, reason: `子菜单最多嵌套 ${MENU_MAX_DEPTH} 层` };
  }
  const content = config.content;
  if (content.type === "photo" && !isHttpUrl(content.mediaUrl)) {
    return { ok: false, reason: "图文消息的图片地址不合法（需 http/https）" };
  }
  if (content.type === "video" && !isHttpUrl(content.mediaUrl)) {
    return { ok: false, reason: "视频消息的地址不合法（需 http/https）" };
  }
  if (content.type === "media_group" && content.items.length === 0) {
    return { ok: false, reason: "相册消息至少需要一个图片或视频" };
  }
  const validateNode = (node: MenuNode, depth: number): string | null => {
    if (node.rows.length > MENU_MAX_ROWS) return `按钮行数不能超过 ${MENU_MAX_ROWS} 行`;
    for (const row of node.rows) {
      if (row.buttons.length > MENU_MAX_BUTTONS_PER_ROW) {
        return `每行最多 ${MENU_MAX_BUTTONS_PER_ROW} 个按钮`;
      }
      for (const button of row.buttons) {
        if (button.action.type === "reply") {
          const replyContent = normalizeReplyContent(button.action);
          if (!replyContent.text.trim() && replyContent.type === "text") {
            return `按钮「${button.text}」的回复内容不能为空`;
          }
          if (replyContent.type === "photo" && !isHttpUrl(replyContent.mediaUrl)) {
            return `按钮「${button.text}」的图片地址不合法`;
          }
          if (replyContent.type === "video" && !isHttpUrl(replyContent.mediaUrl)) {
            return `按钮「${button.text}」的视频地址不合法`;
          }
          if (replyContent.type === "media_group" && replyContent.items.length === 0) {
            return `按钮「${button.text}」的相册至少需要一个图片或视频`;
          }
        }
        if (button.action.type === "verify" && !button.action.verify?.method_id?.trim()) {
          return `按钮「${button.text}」还没有绑定验证方法`;
        }
        if (button.action.type === "tgapi_func" && !isValidTgApiMenuFunc(button.action.tgapi_func)) {
          return `按钮「${button.text}」还没有选择 TGAPI 功能`;
        }
        if (
          (button.action.type === "url" || button.action.type === "web_app") &&
          !isHttpUrl(button.action.url ?? "")
        ) {
          return `按钮「${button.text}」的链接地址不合法`;
        }
        if (button.action.type === "submenu" && !button.submenu && depth < MENU_MAX_DEPTH) {
          return `按钮「${button.text}」还没有创建子菜单`;
        }
        if (button.submenu) {
          const childError = validateNode(button.submenu, depth + 1);
          if (childError) return childError;
        }
        // v4.0.8 「发送一条消息」附加的内嵌按钮：按子菜单同一规则递归校验
        if (hasInlineButtons(button.action) && button.action.inlineButtons) {
          const attachedError = validateNode(button.action.inlineButtons, depth + 1);
          if (attachedError) return `按钮「${button.text}」的消息内嵌按钮：${attachedError}`;
        }
      }
    }
    return null;
  };
  const nodeError = validateNode(config.root, 1);
  if (nodeError) return { ok: false, reason: nodeError };
  return { ok: true };
}

export interface MenuValidationOk {
  ok: true;
}

export interface MenuValidationError {
  ok: false;
  reason: string;
}

export type MenuValidationResult = MenuValidationOk | MenuValidationError;

type MenuApi = Api;

type SendMessageExtra = NonNullable<Parameters<MenuApi["sendMessage"]>[2]>;
export type MenuReplyMarkup = SendMessageExtra["reply_markup"];

export async function sendMenuMessage(
  api: MenuApi,
  chatId: number | string,
  content: MenuMessageContent,
  options?: { replyMarkup?: MenuReplyMarkup; keyboardText?: string },
): Promise<{ messageId: number; keyboardOnAlbum: boolean }> {
  const markup = options?.replyMarkup;
  if (content.type === "photo" && isHttpUrl(content.mediaUrl)) {
    const sent = await api.sendPhoto(chatId, content.mediaUrl, {
      caption: content.text || undefined,
      ...(markup ? { reply_markup: markup } : {}),
    });
    return { messageId: sent.message_id, keyboardOnAlbum: false };
  }
  if (content.type === "video" && isHttpUrl(content.mediaUrl)) {
    const sent = await api.sendVideo(chatId, content.mediaUrl, {
      caption: content.text || undefined,
      ...(markup ? { reply_markup: markup } : {}),
    });
    return { messageId: sent.message_id, keyboardOnAlbum: false };
  }
  if (content.type === "media_group" && content.items.length > 0) {
    await api.sendMediaGroup(
      chatId,
      content.items.map((item) => ({
        type: item.type,
        media: item.url,
        caption: item.caption || undefined,
      })),
    );
    const keyboardMessage = await api.sendMessage(
      chatId,
      options?.keyboardText?.trim() || DEFAULT_TEXT_RESOLVER("kb_album_buttons_hint"),
      options?.replyMarkup ? { reply_markup: options.replyMarkup } : undefined,
    );
    return { messageId: keyboardMessage.message_id, keyboardOnAlbum: true };
  }
  const sent = await api.sendMessage(chatId, content.text || DEFAULT_TEXT_RESOLVER("kb_content_empty"), {
    ...(options?.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
  });
  return { messageId: sent.message_id, keyboardOnAlbum: false };
}
