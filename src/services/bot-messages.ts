/**
 * 机器人默认文案唯一注册表（v3.0.2 文案配置中心）：
 *
 * 铁律：机器人发送的所有默认消息文案都必须可编辑（管理端「功能配置 → 默认文案」），
 * 本文件的常量只作为「默认值 + 文本框回填源」，绝不作为运行时唯一来源。
 *
 * - BOT_TEXT_DEFS：文案项清单（key/标签/默认值/说明），驱动管理端文本框自动生成，
 *   文本框默认回填当前生效值（bots.config.texts[key] ?? 默认值）。
 *   标题必须写清「哪条指令/哪个场景」，说明必须写清「什么时候发给谁」。
 * - resolveBotTexts(config)：合并 bots.config.texts 与默认值，产出运行时文案表，
 *   multi-runtime 注入 ctx.botTexts，各 handler 统一从 ctx.botTexts 取值。
 * - 约定：文案值为空字符串 = 该条消息不发送（handler 必须判空跳过）。
 *
 * v4.0.9 i18n（对齐 @grammyjs/i18n 的模型，文案存于机器人配置而非 Fluent 文件）：
 * - 每条文案有 zh / en 两套默认值；管理端统一组件可再追加任意语言 key（de 等）。
 * - 语言协商顺序（与 @grammyjs/i18n 默认协商器一致）：会话中已选择的语言 →
 *   Telegram 用户的 language_code（仅命中本机器人已配置的语言）→ 默认语言。
 * - 存储：bots.config.texts[key] = 中文（沿用旧结构，旧配置零迁移）；新增
 *   bots.config.textsI18n[语言][key] = 其他语言。缺失翻译回退链：该语言 → en → zh。
 * - 运行时统一经 ctx.t(key, vars) 取值（multi-runtime 注入），与 ctx.t(key, variables) 同形。
 */

import {
  SUPPORT_TEXT_DEFAULTS,
  SUPPORT_TEXT_DEFAULTS_EN,
  SUPPORT_TEXT_KEYS,
  SUPPORT_TEXT_LABELS,
} from "@/services/support-texts";
import { LOCALE_KEY_PATTERN, renderMenuTemplate } from "@/services/menu-config";
import { JOIN_TEXTS } from "@/services/bot-texts/join";
import { GATE_TEXTS } from "@/services/bot-texts/gate";
import { CODE_TEXTS } from "@/services/bot-texts/code";
import { GROUPOPS_TEXTS } from "@/services/bot-texts/groupops";
import { COMMAND_TEXTS } from "@/services/bot-texts/commands";
import { KEYBOARD_TEXTS } from "@/services/bot-texts/keyboard";
import { ERROR_TEXTS } from "@/services/bot-texts/errors";

/** 文案分组（管理端「菜单和键盘」弹窗按组折叠展示） */
export interface BotTextGroup {
  id: string;
  title: string;
  description?: string;
}

export interface BotTextDef {
  key: string;
  label: string;
  /** 中文默认值 */
  defaultValue: string;
  /** 英文默认值（v4.0.9；与 defaultValue 同义，供 en 语言使用） */
  en: string;
  description: string;
  /** 所属分组 id（见 BOT_TEXT_GROUPS；缺省 = core） */
  group?: string;
}

/** 分组清单（顺序即管理端展示顺序） */
export const BOT_TEXT_GROUPS: BotTextGroup[] = [
  {
    id: "core",
    title: "🚀 入口与菜单",
    description: "/start、/menu、/help 等入口消息与菜单运行时提示。",
  },
  {
    id: "support",
    title: "💬 客服支持 / 用户反馈",
    description: "客服支持入口、提交工单、我的工单、工单详情与关闭等全部消息。",
  },
  {
    id: "join",
    title: "🚪 加群验证",
    description: "加群申请、入群欢迎、群内验证提示、验证成功/失败与次数用尽等消息。",
  },
  {
    id: "gate",
    title: "🔐 门禁解锁",
    description: "内嵌按钮 / 自定义键盘 / 指令菜单的解锁验证提示与结果消息。",
  },
  {
    id: "code",
    title: "🔢 验证码输入",
    description: "私聊/群内回复验证码时的受理、错误与成功消息。",
  },
  {
    id: "groupops",
    title: "🧰 群管家（签到 / 关键词 / 违规词）",
    description: "签到积分、关键词自动回复、违规词防护的指令回复与提示。",
  },
  {
    id: "commands",
    title: "⌨️ 指令菜单",
    description: "内置指令（/id、/ping、/help 等）的回复与未知指令提示。",
  },
  {
    id: "keyboard",
    title: "⌨️ 自定义键盘 / 消息内嵌按钮",
    description: "按钮点击后的系统提示（动作不存在、已在主菜单、相册按钮消息等）。",
  },
  {
    id: "errors",
    title: "⚠️ 系统与错误提示",
    description: "机器人运行异常、功能未启用、权限不足等通用提示。",
  },
];

/** /start 欢迎文案默认值（纯文本；历史 MarkdownV2 常量退役，避免双源） */
export const DEFAULT_START_WELCOME_TEXT = [
  "🤖 TGuard 群组验证机器人",
  "",
  "🛡️ 自动验证新成员身份，防止机器人和恶意用户进入群组",
  "",
  "功能：",
  "• 新成员申请加群时自动发送验证链接",
  "• 通过人机验证后自动批准加群",
  "• 支持多种验证码服务(hCaptcha、Cap.js、Turnstile)",
  "",
  "使用 /help 查看更多信息",
  "",
  "👇 也可以直接点击下方菜单按钮：",
].join("\n");

export const DEFAULT_HELP_TEXT = [
  "🤖 TGuard 群组验证机器人",
  "",
  "🛡️ 自动验证新成员身份，防止机器人和恶意用户进入群组",
  "",
  "使用说明：",
  "如何使用请见 README（https://github.com/SideCloudGroup/TGuard）",
  "",
  "技术支持：",
  "由 TGuard（https://github.com/SideCloudGroup/TGuard）提供技术支持",
].join("\n");

/** /start 欢迎文案英文默认值（v4.0.9 i18n） */
export const DEFAULT_START_WELCOME_TEXT_EN = [
  "🤖 TGuard Group Verification Bot",
  "",
  "🛡️ Automatically verifies new members to keep bots and malicious users out of the group",
  "",
  "Features:",
  "• Sends a verification link automatically when a new member requests to join",
  "• Approves the join request automatically once the human check passes",
  "• Supports multiple captcha services (hCaptcha, Cap.js, Turnstile)",
  "",
  "Use /help for more information",
  "",
  "👇 Or simply tap one of the menu buttons below:",
].join("\n");

/** /help 帮助说明英文默认值（v4.0.9 i18n） */
export const DEFAULT_HELP_TEXT_EN = [
  "🤖 TGuard Group Verification Bot",
  "",
  "🛡️ Automatically verifies new members to keep bots and malicious users out of the group",
  "",
  "How to use:",
  "See the README for instructions (https://github.com/SideCloudGroup/TGuard)",
  "",
  "Support:",
  "Technical support is provided by TGuard (https://github.com/SideCloudGroup/TGuard)",
].join("\n");

/**
 * 群组「提示文案」产品默认值（v3.0.3 合并输码引导 —— 用户要求完整消息默认回填在
 * 群组信息文本框中编辑）。运行时把该文案整条发送，不再额外拼接引导句。
 * 旧默认值「🔐 请回复本消息并输入验证码完成验证」在读取时归一为 NULL（mapGroupSettings），
 * 老群组自动升级为新默认，用户无感。
 */
export const DEFAULT_GROUP_PROMPT_TEXT = [
  "🔐 请输入验证码完成验证",
  "",
  "请直接在下方输入框发送验证码，无需回复本消息。",
].join("\n");

/** 群组提示文案的历史默认值（读取时归一为 NULL 的迁移哨兵） */
export const LEGACY_GROUP_PROMPT_TEXT = "🔐 请回复本消息并输入验证码完成验证";

/** 机器人文案清单：管理端「默认文案配置」区块按此渲染，全部默认回填 */
export const BOT_TEXT_DEFS: BotTextDef[] = [
  {
    key: "start_welcome",
    group: "core",
    label: "/start 欢迎消息（用户首次打开机器人时回复）",
    defaultValue: DEFAULT_START_WELCOME_TEXT,
    en: DEFAULT_START_WELCOME_TEXT_EN,
    description:
      "场景：用户在 Telegram 打开与机器人的私聊、发送 /start（或点「启动」按钮）时的第一段回复。支持换行与变量 {{bot_name}}、{{bot_username}}、{{chat_title}}；置空 = /start 不发欢迎文本（内嵌菜单开启时仍会发菜单提示）。",
  },
  {
    key: "start_no_menu",
    group: "core",
    label: "/start 回复（「消息内嵌按钮」面板关闭时）",
    defaultValue: "🤖 TGuard 机器人\n\n发送 /help 查看可用指令。",
    en: "🤖 TGuard Bot\n\nSend /help to see the available commands.",
    description:
      "场景：机器人「功能配置 → 菜单与键盘」的内嵌按钮面板被关闭时，用户发 /start 的纯文本回复。置空 = 该场景 /start 不回复文本。",
  },
  {
    key: "start_keyboard",
    group: "core",
    label: "/start 回复（自定义键盘模式时）",
    defaultValue: "🤖 TGuard 机器人\n\n👇 请使用下方自定义键盘按钮：",
    en: "🤖 TGuard Bot\n\n👇 Please use the custom keyboard buttons below:",
    description:
      "场景：界面模式为「自定义键盘」时，用户发 /start 的回复文案，消息底部附带自定义键盘。置空 = 只发键盘不发文本。",
  },
  {
    key: "menu_hint",
    group: "core",
    label: "/menu 菜单提示（点击菜单按钮 / 发送 /menu 时）",
    defaultValue: "👇 请通过下方菜单按钮继续操作：",
    en: "👇 Please continue with the menu buttons below:",
    description:
      "场景：用户发送 /menu 指令或点击「菜单」按钮时回复的提示语，消息底部附带内嵌按钮菜单；「消息内嵌按钮」面板关闭时本条整体不发送。置空 = 只发菜单不发提示语。",
  },
  {
    key: "help_text",
    group: "core",
    label: "/help 帮助说明（用户发送 /help 时回复）",
    defaultValue: DEFAULT_HELP_TEXT,
    en: DEFAULT_HELP_TEXT_EN,
    description:
      "场景：用户发送 /help 或点击「帮助」菜单项时回复的整段使用说明。置空 = /help 不回复。",
  },
  {
    key: "dm_join_prompt",
    group: "join",
    label: "入群申请私聊提示（用户点击「申请加入群组」后机器人私聊发送）",
    defaultValue: "✅ 已收到你的入群申请，请直接在此发送验证码完成验证。",
    en: "✅ Your join request has been received. Please send the verification code right here to complete verification.",
    description:
      "场景：用户通过邀请链接/深链提交加群申请（chat_join_request）后，机器人在与该用户的私聊中发送的引导语 —— 用户就地直接发送验证码即可完成验证（外部卡密验证）。支持变量 {{bot_name}}、{{bot_username}}、{{chat_title}}。置空 = 申请后机器人不主动发任何私聊消息。",
  },
  {
    key: "attempts_exhausted",
    group: "join",
    label: "验证次数用尽提示（私聊输码错误次数超上限时）",
    defaultValue: "超出验证次数, 请重新申请加入群组",
    en: "You have used up all verification attempts. Please request to join the group again.",
    description:
      "场景：用户私聊输码连续错误达到最大尝试次数（群组设置 max_attempts，默认 3 次），验证会话失效后机器人发送的最终提示。支持变量 {{bot_name}}、{{bot_username}}。置空 = 次数用尽时机器人不回复。",
  },
  {
    key: "dm_join_success",
    group: "join",
    label: "审批通过私聊祝贺（加群申请被批准后机器人私聊发送）",
    defaultValue: "🎉 验证成功！您已成功加入 {{chat_title}}，欢迎！",
    en: "🎉 Verified! You have successfully joined {{chat_title}}. Welcome!",
    description:
      "场景：加群申请被机器人自动批准（approveChatJoinRequest 成功）后，机器人在私聊发送的祝贺消息，附带「前往群组」跳转按钮。支持变量 {{bot_name}}、{{bot_username}}、{{chat_title}}。置空 = 不发送祝贺消息（按钮也随之不发送）。",
  },
  // v4.0.8 客服支持 / 用户反馈（工单）全部消息文案：字段清单与默认值在 services/support-texts.ts
  ...SUPPORT_TEXT_KEYS.map((key) => ({
    key: `support_${key}`,
    group: "support",
    label: SUPPORT_TEXT_LABELS[key].label,
    defaultValue: SUPPORT_TEXT_DEFAULTS[key],
    en: SUPPORT_TEXT_DEFAULTS_EN[key],
    description: SUPPORT_TEXT_LABELS[key].description,
  })),
  // v4.0.9：各功能模块的运行时文案（按组拆分定义，见 src/services/bot-texts/）
  ...JOIN_TEXTS,
  ...GATE_TEXTS,
  ...CODE_TEXTS,
  ...GROUPOPS_TEXTS,
  ...COMMAND_TEXTS,
  ...KEYBOARD_TEXTS,
  ...ERROR_TEXTS,
];

/** 默认值速查表（运行时 fallback） */
export const BOT_TEXT_DEFAULTS: Record<string, string> = Object.fromEntries(
  BOT_TEXT_DEFS.map((def) => [def.key, def.defaultValue]),
);

/** 文案变量取值（v3.0.3：所有默认文案统一支持 {{bot_name}} / {{bot_username}} / {{chat_title}}） */
export interface BotTextVars {
  /** 机器人名称（运行时 = Telegram 侧 first_name；仿真屏 = 机器人配置名） */
  botName?: string | null;
  /** 机器人用户名（不含 @；空 = {{bot_username}} 替换为空串） */
  botUsername?: string | null;
  /** 当前群组名称（私聊场景为空） */
  chatTitle?: string | null;
}

/**
 * 文案变量插值（所有默认文案发送前统一调用）：
 *   {{bot_name}}      → 机器人名称（vars.botName 未提供 = 保留占位不替换；
 *                        提供但为空 = TGuard）
 *   {{bot_username}}  → @用户名（未提供 = 保留占位；提供但为空 = 替换为空串）
 *   {{chat_title}}    → 当前群组名称（未提供 = 保留占位；提供但为空 = 替换为空串）
 */
export function renderBotTextVars(text: string, vars: BotTextVars = {}): string {
  if (!text) return text;
  let out = text;
  if (vars.botName !== undefined) {
    out = out.replaceAll("{{bot_name}}", vars.botName?.trim() || "TGuard");
  }
  if (vars.botUsername !== undefined) {
    out = out.replaceAll("{{bot_username}}", vars.botUsername?.trim() ? `@${vars.botUsername.trim()}` : "");
  }
  if (vars.chatTitle !== undefined) {
    out = out.replaceAll("{{chat_title}}", vars.chatTitle?.trim() ?? "");
  }
  return out;
}

/**
 * 合并 bots.config.texts 与默认值 → 运行时文案表。
 * 显式空串 = 用户选择不发送该条消息（保留空串语义，不回落默认值）；
 * undefined/缺失 = 未配置 → 使用默认值。
 */
export function resolveBotTexts(configTexts: unknown): Record<string, string> {
  const merged: Record<string, string> = { ...BOT_TEXT_DEFAULTS };
  if (configTexts && typeof configTexts === "object" && !Array.isArray(configTexts)) {
    for (const [key, value] of Object.entries(configTexts as Record<string, unknown>)) {
      if (typeof value === "string") merged[key] = value;
    }
  }
  return merged;
}


/** 英文默认值速查表 */
export const BOT_TEXT_DEFAULTS_EN: Record<string, string> = Object.fromEntries(
  BOT_TEXT_DEFS.map((def) => [def.key, def.en]),
);

/** 文案定义速查表（key → 定义） */
export const BOT_TEXT_DEF_MAP: Record<string, BotTextDef> = Object.fromEntries(
  BOT_TEXT_DEFS.map((def) => [def.key, def]),
);

/** 默认语言（语言协商全部落空时使用；与 @grammyjs/i18n 的 defaultLocale 同义） */
export const BOT_DEFAULT_LOCALE = "zh";
/** 第二默认语言（英文；用户追加语言的缺失翻译按英文处理） */
export const BOT_SECONDARY_LOCALE = "en";

export { LOCALE_KEY_PATTERN } from "@/services/menu-config";

/** bots.config.textsI18n：语言 → (key → 文案) */
export type BotTextsI18n = Record<string, Record<string, string>>;

/** 从未知来源解析 textsI18n（非法结构 = 未配置） */
export function parseBotTextsI18n(raw: unknown): BotTextsI18n {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: BotTextsI18n = {};
  for (const [lang, table] of Object.entries(raw as Record<string, unknown>)) {
    if (!LOCALE_KEY_PATTERN.test(lang) || typeof table !== "object" || table === null || Array.isArray(table)) continue;
    const entries: Record<string, string> = {};
    for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
      if (typeof value === "string") entries[key] = value;
    }
    out[lang] = entries;
  }
  return out;
}

/** 从未知来源解析 bots.config.texts（与 resolveBotTexts 同规则，仅取出显式字符串项） */
export function parseBotTexts(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** i18n 文案来源（机器人配置中的两个存储位） */
export interface BotTextSource {
  texts: Record<string, string>;
  textsI18n: BotTextsI18n;
}

/**
 * 文案模板渲染：{{#var}}…{{/var}} 条件段（变量非空才输出段内内容，可嵌套），
 * 其余 {{var}} 取值规则与管理端模板一致（renderMenuTemplate）。
 */
export function renderBotTextTemplate(template: string, vars: Record<string, unknown>): string {
  const section = /\{\{#\s*([\w.[\]-]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g;
  let out = template;
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false;
    out = out.replace(section, (_match, path: string, body: string) => {
      changed = true;
      return renderMenuTemplate(`{{${path}}}`, vars) !== "" ? body : "";
    });
    if (!changed) break;
  }
  return renderMenuTemplate(out, vars);
}

/** 取某语言的显式配置值；未配置 = undefined（交给回退链） */
function explicitText(source: BotTextSource, key: string, locale: string): string | undefined {
  if (locale === BOT_DEFAULT_LOCALE) {
    const value = source.texts[key];
    return typeof value === "string" ? value : undefined;
  }
  const value = source.textsI18n[locale]?.[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * 按语言解析一条文案：显式配置（空串 = 不发送）→ 该语言默认值；
 * 用户追加语言缺失翻译时按英文处理。未登记的 key 返回空串。
 */
export function resolveBotText(source: BotTextSource, key: string, locale: string): string {
  const own = explicitText(source, key, locale);
  if (own !== undefined) return own;
  const def = BOT_TEXT_DEF_MAP[key];
  // 英文：未配置取内置英文默认值；用户追加语言：未填写的条目依次取中文配置、中文默认值
  const fallback =
    locale === BOT_SECONDARY_LOCALE ? undefined : explicitText(source, key, BOT_DEFAULT_LOCALE);
  if (fallback !== undefined) return fallback;
  return locale === BOT_SECONDARY_LOCALE ? def?.en ?? def.defaultValue : def?.defaultValue ?? "";
}

/** 文案解析函数：按固定语言/基础变量取值（与 ctx.t 同形，供无更新上下文的发送点使用） */
export type BotTextResolver = (key: string, vars?: Record<string, unknown>) => string;

/** 创建固定语言的文案解析函数（baseVars 为该发送点的通用变量，调用方变量优先） */
export function createBotTextResolver(
  source: BotTextSource,
  locale: string,
  baseVars: Record<string, unknown> = {},
): BotTextResolver {
  return (key, vars = {}) => renderBotTextTemplate(resolveBotText(source, key, locale), { ...baseVars, ...vars });
}

/** 本机器人已配置文案的语言集合（zh/en 始终可用 + textsI18n 中出现的语言 key） */
export function supportedBotLocales(source: BotTextSource): string[] {
  return [...new Set([BOT_DEFAULT_LOCALE, BOT_SECONDARY_LOCALE, ...Object.keys(source.textsI18n)])];
}

/** ISO 语言码 → 语言 key（主子标签小写；zh-hans → zh；非法 = null） */
export function localeFromLanguageCode(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  const primary = code.trim().toLowerCase().split("-")[0];
  return /^[a-z]{2}$/.test(primary) ? primary : null;
}

/**
 * 语言协商（顺序与 @grammyjs/i18n 默认协商器一致）：
 * 会话中已选择的语言 → Telegram 用户 language_code（仅命中已配置语言）→ 默认语言。
 * nonZhDefault：非中文且未命中已配置语言时使用的语言（TGAPI 申请机器人沿用「非中文 = 英文」的既有行为）。
 */
export function negotiateBotLocale(input: {
  remembered?: string | null;
  languageCode?: string | null;
  supported: string[];
  nonZhDefault?: string;
}): string {
  const { supported } = input;
  if (input.remembered && supported.includes(input.remembered)) return input.remembered;
  const detected = localeFromLanguageCode(input.languageCode);
  if (detected === BOT_DEFAULT_LOCALE) return BOT_DEFAULT_LOCALE;
  if (detected && supported.includes(detected)) return detected;
  return input.nonZhDefault ?? BOT_DEFAULT_LOCALE;
}
