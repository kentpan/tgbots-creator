import type { Context, Keyboard as KeyboardMarkup, SessionFlavor } from "grammy";
import type { Menu } from "@grammyjs/menu";
import type { BotSessionData } from "./session-storage";
import type { BotFeatureConfig } from "@/services/bot-feature-config";

/**
 * 管理后台机器人的统一上下文：含 grammY session（支持外部存储：SQLite/D1/R2）。
 *
 * botMenu：当前机器人实例自己安装的根菜单（@grammyjs/menu 官方约束：Menu 实例只能
 * 发送到安装了它的 bot 上 —— src/bot/menus.ts 的全局 mainMenu 仅装在主 bot，
 * 菜单 bot（bots 表实例）发送它会抛 "Cannot send menu"。multi-runtime 的
 * createMenuBot 通过中间件把实例菜单写入 ctx.botMenu，cmdStart/cmdMenu 优先使用）。
 */
export type BotContext = Context &
  SessionFlavor<BotSessionData> & {
    botMenu?: Menu<Context>;
    /** v2.2.0 自定义键盘（ReplyKeyboard）：multi-runtime 按实例配置注入，cmdStart 欢迎消息附带 */
    customKeyboard?: KeyboardMarkup;
    /** v2.3 界面模式标记：true = 键盘模式（cmdStart 不发内嵌菜单，只发键盘欢迎） */
    interfaceKeyboardMode?: boolean;
    /** v2.3 内嵌按钮面板开关：false = cmdStart 不发内嵌菜单（面板全关时发纯文本） */
    interfaceMenuEnabled?: boolean;
    /** 管理后台可编辑的 /start 欢迎消息；空值时使用产品默认文案。 */
    startWelcomeText?: string;
    /** v3.0.2 文案配置中心：bots.config.texts 与默认值合并后的运行时文案表（services/bot-messages.ts） */
    botTexts?: Record<string, string>;
    /** v4.0.9 i18n：本次更新的协商语言 key（zh / en / 用户追加语言；multi-runtime 注入） */
    locale?: string;
    /** v4.0.9 i18n：bots.config.textsI18n 原样解析（语言 → key → 文案），用于判断某语言是否有显式配置 */
    botTextsI18n?: Record<string, Record<string, string>>;
    /**
     * v4.0.9 i18n：按协商语言取文案（与 @grammyjs/i18n 的 ctx.t(key, variables) 同形）。
     * 已渲染通用变量（{{user_id}}、{{first_name}}、{{chat_title}}、{{bot_name}}、{{bot_username}}），
     * 调用方可再传入业务变量（{{id}} 等）；空串 = 该条文案配置为不发送。
     */
    t?: (key: string, vars?: Record<string, unknown>) => string;
    /** v3.0.6 群管家套件：当前机器人行 id（bots.id；主 bot 无行 id 时不注入 → 群管家指令优雅提示未启用） */
    botId?: bigint;
    /** v3.0.6 群管家套件：当前机器人功能面板配置（multi-runtime 注入；群管家指令按面板开关门禁） */
    botFeature?: BotFeatureConfig;
  /** v4.0.8 客服支持 / 用户反馈运行时依赖（multi-runtime 注入：文案解析 / 恢复键盘 / 机器人用户名） */
  botSupport?: import("./handlers/support").SupportRuntimeDeps;
  };
