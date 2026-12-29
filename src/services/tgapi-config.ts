/**
 * TGAPI申请 机器人配置（v2.1.7）—— 当前项目 Telegram API 申请机器人。
 *
 * 全部可调参数收敛为 bots.config JSON 的 tgapi 段，由管理后台「TGAPI申请」页面创建/配置。
 *
 * v2.1.7 变更：
 * - 对话文案内置中文/英文两套（v4.0.9 起可追加语言；按用户 language_code 协商：中文 → 中文，
 *   其余一律英文，仅在配置了该语言时使用该语言；
 *   v2.1.14 起语言切换为消息内嵌按钮「语言切换」（action.type=language），
 *   不再提供 /language 指令）；文案覆盖从单语言改为按语言（zh/en）覆盖，
 *   旧版扁平 texts 覆盖自动迁移为 zh 覆盖（兼容既有机器人配置）。
 * v2.2.2 变更：
 * - askAppDetails（申请人对话中自定义 APP 名称/描述）移除：创建 API 直接
 *   手机号 → 登录码，APP 参数用键盘「设置Title/设置Description/设置平台」
 *   预配置（会话偏好）或管理端默认值（平台随机选一）。
 * - /skip 指令移除；unlockSuccess 单独成功消息移除（解锁后直接进入下一步，
 *   消灭双消息）；全部常规对话文案纳入 TgApiBotTexts（配置框预填默认值）。
 */

import {
  parseCustomKeyboardConfig,
  type CustomKeyboardConfig,
} from "@/services/custom-keyboard";
import { LOCALE_KEY_PATTERN, renderMenuTemplate } from "@/services/menu-config";
import {
  BOT_DEFAULT_LOCALE,
  BOT_SECONDARY_LOCALE,
  negotiateBotLocale,
} from "@/services/bot-messages";
import {
  flattenSupportTexts,
  SUPPORT_TEXT_DEFAULTS,
  SUPPORT_TEXT_DEFAULTS_EN,
  SUPPORT_TEXT_FIELD_KEYS,
  type SupportFlatTexts,
} from "@/services/support-texts";

/**
 * TGAPI 对话语言：内置 zh/en；v4.0.9 起管理端可追加语言（de 等标准 key），
 * 运行期按用户 language_code 协商到已配置的语言（中文 → 中文，其余一律英文，除非配置了该语言）。
 */
export type TgApiLang = string;

/**
 * 门禁解锁方式（v2.3 星星解锁已移除：类型保留 "stars" 仅为兼容存量字段与运行时类型签名，
 * 解析层强制归一为 "captcha"，任何配置路径都无法再产生 stars 门禁）。
 */
export type TgApiUnlockMode = "captcha" | "stars";

/** my.telegram.org APP 创建平台清单（原 Config.APP_PLATFORM 逐字保留） */
export const TGAPI_APP_PLATFORMS = [
  "android",
  "ios",
  "wp",
  "bb",
  "desktop",
  "web",
  "ubp",
  "other",
] as const;

/**
 * 单语言对话文案（v2.2.2 起全量可配置：机器人发出的每一条常规对话消息都在这里，
 * 管理端配置框全部预填内置默认值；{{var}} 槽位在发送时按真实上下文渲染）。
 */
/** 单语言对话文案核心字段（v2.2.2 起全量可配置；v4.0.8 客服支持文案见 TgApiBotTexts） */
export interface TgApiCoreTexts {
  /** 主键盘菜单消息（/start 与各操作后附键盘重新显示的消息正文） */
  start: string;
  /** 门禁提示（唯一门禁消息：force-reply 提问 / 键盘模式随「授权认证」内嵌按钮发送，不再叠加输入提示） */
  unlockPrompt: string;
  /** v2.2.7 键盘模式门禁：点击内嵌按钮后的输码提示（等待用户文本输入验证码） */
  unlockCodePrompt: string;
  /** v2.2.7 键盘模式门禁消息的内嵌按钮文案（点击后进入输码验证） */
  gateButton: string;
  /** 手机号提示（request_contact 键盘随消息发送） */
  askPhone: string;
  /** 原 AFTER_RECVD_CODE_TEXT（登录码提示，随消息移除底部键盘） */
  afterRecvdCode: string;
  /** 原 BEFORE_SUCC_LOGIN（登录码受理后的提交进度提示） */
  beforeSuccLogin: string;
  /** 原 ERRED_PAGE（提交失败时编辑到进度消息） */
  erredPage: string;
  /** 原 IN_VALID_CODE_PVDED */
  invalidCode: string;
  /** 原 IN_VALID_PHNO_PVDED */
  invalidPhone: string;
  /** v2.2.8 手机号非 + 开头的本地格式校验提示（不发起真实请求直接拦截） */
  invalidPhoneFormat: string;
  /** 设置Title 提示，{default} 占位符替换为管理端默认 APP 名称 */
  askAppTitle: string;
  /** 设置Description 提示，{default} 占位符替换为管理端默认 APP 描述 */
  askAppDescription: string;
  /** 帮助按钮/指令回复（未配置按钮槽位消息时使用） */
  helpText: string;
  /** 客服支持按钮/指令回复（未配置按钮槽位消息时使用） */
  supportText: string;
  /** 未匹配任何键盘按钮/指令时的提示 */
  unknownInputHint: string;
  /** 设置平台：平台键盘消息提示 */
  askPlatform: string;
  /** 设置平台完成确认，{{platform}} = 平台名（随主键盘一并重新显示） */
  platformSet: string;
  /** 设置Title 完成确认，{{title}} = 所设名称 */
  titleSet: string;
  /** 设置Description 完成确认，{{description}} = 所设描述 */
  descriptionSet: string;
  /** 创建API：已创建过时的提示 */
  alreadyCreated: string;
  /** 我的API：尚未创建时的提示 */
  myApiEmpty: string;
  /** 我的API：结果消息，{{phone}}/{{api_id}}/{{api_hash}} */
  myApiResult: string;
  /** 主菜单层收到联系人卡片时的提示 */
  contactAtMenu: string;
  /** my.telegram.org 登录被拒后的最终提示（附主键盘），{{error}} = 原因摘要 */
  loginRejected: string;
  /** request_contact 授权按钮文案 */
  shareContactLabel: string;
  /** request_contact 流程的取消按钮文案 */
  cancelLabel: string;
  /** v4.0.9 群组内 /start 的私聊引导（随「打开私聊」按钮发送） */
  groupStartHint: string;
  /** v4.0.9 「打开私聊」按钮文案（群组内 /start 引导） */
  openChatButton: string;
  /** v4.0.9 群组内点击「授权认证」按钮的私聊引导（随按钮发送） */
  gateGroupHint: string;
  /** v4.0.9 「私聊完成授权认证」按钮文案（群组内引导私聊授权） */
  gatePrivateButton: string;
  /** v4.0.9 已解锁用户再次点击「授权认证」按钮的回调提示 */
  alreadyAuthorized: string;
  /** v4.0.9 已创建过 API 后点击「创建API」的提示（引导到「设置平台」子菜单） */
  platformHint: string;
  /** v4.0.9 语言切换按钮指向未知语言时的提示 */
  languageSwitchFailed: string;
  /** v4.0.9 未知 TGAPI 功能提示，{{func}} = 功能名 */
  unknownFunc: string;
  /** v4.0.9 连续 3 次手机号格式错误的最终提示，{{text}} = 手机号格式错误文案 */
  phoneFormatExhausted: string;
  /** v4.0.9 支付预结单被拒时的提示（Telegram 客户端展示） */
  paymentInvalid: string;
  /** v4.0.9 平台选择键盘的返回按钮文案 */
  backButton: string;
  /** v4.0.9 APP 申请成功消息，{{phone}}/{{api_id}}/{{api_hash}}（HTML 转义后渲染） */
  appResult: string;
  /** v4.0.9 该号码已申请过 API 的消息，{{phone}}/{{api_id}}/{{api_hash}}（HTML 转义后渲染） */
  appAlreadyApplied: string;
  /** v4.0.9 APP 抓取/创建失败时写入 {{error}} 的原因摘要 */
  appCreateFailed: string;
  /** v4.0.9 平台选择键盘的 8 个按钮文案（platformSet 的 {{platform}} 取对应名称） */
  platformLabelAndroid: string;
  platformLabelIos: string;
  platformLabelWp: string;
  platformLabelBb: string;
  platformLabelDesktop: string;
  platformLabelWeb: string;
  platformLabelUbp: string;
  platformLabelOther: string;
}

/**
 * v4.0.8：TGAPI 申请机器人对话文案 = 核心字段 + 客服支持 / 用户反馈（工单）全部消息文案
 * （扁平键 supportXxx，字段清单与默认值在 services/support-texts.ts，管理端「消息配置」中英文双语可编辑）
 */
export type TgApiBotTexts = TgApiCoreTexts & SupportFlatTexts & Record<TgApiSystemTextKey, string>;

/**
 * v4.0.9：运行期系统提示（网络重试、门禁风控、取消等）全部纳入可配置文案 ——
 * 以 sys 前缀的扁平键登记在 TgApiBotTexts（管理端「消息配置」统一组件编辑），
 * 带参数的条目在注册表中以 {{var}} 模板保存，由 resolveTgApiSystemTexts 组装成带参函数。
 */
export interface TgApiSystemTexts {
  networkRetry: string;
  /** 网络故障后追加的说明（外部 API 核验网络错误不计入任何代价） */
  unlockNetworkRetry: string;
  /** 解锁状态落库回读失败（绝不发送成功提示，直接要求重试） */
  unlockPersistFail: string;
  switchedToStars: string;
  methodMissing: string;
  methodUnavailable: string;
  methodConfigInvalid: string;
  starsNotConfigured: string;
  starsInvoiceHint: (amount: string) => string;
  starsInvoicePending: string;
  sessionLost: string;
  requestLoginCodeFail: () => string;
  /** 请求过多触发 my.telegram.org 24h 风控时的唯一文案 */
  requestCodeRejected24h: string;
  /** v4.0.6 网络/超时类基础设施故障的统一文案（busy 分类） */
  serverBusy: string;
  pipelineFail: () => string;
  /** 语言切换按钮（v2.1.14 起 /language 指令已移除）点击后的切换确认文案 */
  languageHelp: (current: string) => string;
  titleInvalid: string;
  descriptionInvalid: string;
  /** v4.0.6 连续 3 次核验失败触发风控时的唯一文案（触发当下） */
  gateBanTriggered: string;
  /** v4.0.6 风控中再次尝试验证的提示（minutes = 剩余分钟，向上取整） */
  gateBanActive: (minutes: number) => string;
  /** v4.0.6 「取消」键盘按钮重置流程时的确认文案（随 remove_keyboard 发送，清残留键盘） */
  cancelled: string;
}

/** 系统提示的扁平键名（TgApiBotTexts 字段） */
export type TgApiSystemTextKey =
  | "sysNetworkRetry"
  | "sysUnlockNetworkRetry"
  | "sysUnlockPersistFail"
  | "sysSwitchedToStars"
  | "sysMethodMissing"
  | "sysMethodUnavailable"
  | "sysMethodConfigInvalid"
  | "sysStarsNotConfigured"
  | "sysStarsInvoiceHint"
  | "sysStarsInvoicePending"
  | "sysSessionLost"
  | "sysRequestLoginCodeFail"
  | "sysRequestCodeRejected24h"
  | "sysServerBusy"
  | "sysPipelineFail"
  | "sysLanguageHelp"
  | "sysLanguageNameZh"
  | "sysLanguageNameEn"
  | "sysTitleInvalid"
  | "sysDescriptionInvalid"
  | "sysGateBanTriggered"
  | "sysGateBanActive"
  | "sysCancelled";

/** 系统提示表单字段（追加到 TGAPI_TEXT_FIELD_KEYS） */
export const TGAPI_SYSTEM_TEXT_FIELD_KEYS: { name: TgApiSystemTextKey; label: string }[] = [
  { name: "sysNetworkRetry", label: "系统提示 · 网络波动重试" },
  { name: "sysUnlockNetworkRetry", label: "系统提示 · 解锁核验网络错误" },
  { name: "sysUnlockPersistFail", label: "系统提示 · 解锁状态保存失败" },
  { name: "sysSwitchedToStars", label: "系统提示 · 已切换星星解锁" },
  { name: "sysMethodMissing", label: "系统提示 · 未配置解锁验证方式" },
  { name: "sysMethodUnavailable", label: "系统提示 · 解锁验证方式不可用" },
  { name: "sysMethodConfigInvalid", label: "系统提示 · 解锁配置异常" },
  { name: "sysStarsNotConfigured", label: "系统提示 · 未配置星星解锁金额" },
  { name: "sysStarsInvoiceHint", label: "系统提示 · 星星支付引导（{{amount}}）" },
  { name: "sysStarsInvoicePending", label: "系统提示 · 待完成星星支付" },
  { name: "sysSessionLost", label: "系统提示 · 会话状态丢失" },
  { name: "sysRequestLoginCodeFail", label: "系统提示 · 登录码请求失败" },
  { name: "sysRequestCodeRejected24h", label: "系统提示 · 号码被 my.telegram.org 限制" },
  { name: "sysServerBusy", label: "系统提示 · 服务器繁忙" },
  { name: "sysPipelineFail", label: "系统提示 · 申请处理未完成" },
  { name: "sysLanguageHelp", label: "系统提示 · 语言切换确认（{{language}}）" },
  { name: "sysLanguageNameZh", label: "系统提示 · 中文语言名称" },
  { name: "sysLanguageNameEn", label: "系统提示 · 英文语言名称" },
  { name: "sysTitleInvalid", label: "系统提示 · APP 名称不合法" },
  { name: "sysDescriptionInvalid", label: "系统提示 · APP 描述不合法" },
  { name: "sysGateBanTriggered", label: "系统提示 · 连续失败触发限制" },
  { name: "sysGateBanActive", label: "系统提示 · 限制中（{{minutes}}）" },
  { name: "sysCancelled", label: "系统提示 · 已取消当前操作" },
];

/** 系统提示中文默认值（与 v4.0.8 的 TGAPI_SYSTEM_TEXTS.zh 逐字一致；带参数项为 {{var}} 模板） */
const TGAPI_SYSTEM_TEXTS_ZH: Record<TgApiSystemTextKey, string> = {
  sysNetworkRetry: "🌐 网络波动，正在重试...",
  sysUnlockNetworkRetry: "本次未消耗任何额度，请重新发送解锁验证码。",
  sysUnlockPersistFail: "解锁状态保存失败，请稍后重试。",
  sysSwitchedToStars: "当前解锁方式已切换为星星支付，请发送 /start 获取支付发票。",
  sysMethodMissing: "机器人尚未配置解锁验证方式，请联系管理员。",
  sysMethodUnavailable: "解锁验证方式不可用，请联系管理员。",
  sysMethodConfigInvalid: "解锁配置异常，请联系管理员。",
  sysStarsNotConfigured: "机器人尚未配置星星解锁金额，请联系管理员。",
  sysStarsInvoiceHint: "💡 请在上方发票中点击「支付 {{amount}} ⭐」完成解锁；支付成功后将自动开始 TGAPI 申请流程。",
  sysStarsInvoicePending: "请先完成星星解锁：点击支付发票中的「支付」按钮；发送 /start 可重新获取发票。",
  sysSessionLost: "会话状态已丢失，请重新发送手机号（或发送 /start 重新开始）。",
  sysRequestLoginCodeFail: "⚠️ 登录码请求未能完成，请检查手机号后稍后重试，或发送 /start 重新开始。",
  sysRequestCodeRejected24h:
    "⌛ 由于请求过多，my.telegram.org 已暂时限制该号码。限制针对号码本身，重复尝试无效，请大约一天后再试。",
  sysServerBusy: "⚠️ 服务器繁忙，请稍后重试。",
  sysPipelineFail: "⚠️ 申请处理未能完成，请稍后重试，或发送 /start 重新开始。",
  sysLanguageHelp: "✅ 语言已切换 / Language switched：{{language}}",
  sysLanguageNameZh: "中文",
  sysLanguageNameEn: "English",
  sysTitleInvalid: "APP 名称不合法：请输入 1-32 个字符。",
  sysDescriptionInvalid: "APP 描述不合法：请输入 1-200 个字符。",
  sysGateBanTriggered: "⚠️ 连续 3 次验证失败，请 30 分钟后再试。",
  sysGateBanActive: "⚠️ 验证失败次数过多，请约 {{minutes}} 分钟后再试。",
  sysCancelled: "❌ 已取消当前操作。",
};

/** 系统提示英文默认值（与 v4.0.8 的 TGAPI_SYSTEM_TEXTS.en 逐字一致；带参数项为 {{var}} 模板） */
const TGAPI_SYSTEM_TEXTS_EN: Record<TgApiSystemTextKey, string> = {
  sysNetworkRetry: "🌐 Network fluctuation, retrying...",
  sysUnlockNetworkRetry: "Nothing was consumed this time. Please send your unlock code again.",
  sysUnlockPersistFail: "Failed to save the unlock state. Please try again later.",
  sysSwitchedToStars:
    "Unlocking has been switched to Telegram Stars. Please send /start to get the payment invoice.",
  sysMethodMissing: "The unlock verification method has not been configured yet. Please contact the admin.",
  sysMethodUnavailable:
    "The unlock verification method is currently unavailable. Please contact the admin.",
  sysMethodConfigInvalid: "The unlock configuration is broken. Please contact the admin.",
  sysStarsNotConfigured: "The Stars unlock amount has not been configured yet. Please contact the admin.",
  sysStarsInvoiceHint:
    "💡 Please tap \"Pay {{amount}} ⭐\" on the invoice above to unlock; the TGAPI application flow will start automatically afterwards.",
  sysStarsInvoicePending:
    "Please finish the Stars unlock first: tap \"Pay\" on the payment invoice above; send /start to get a new invoice.",
  sysSessionLost:
    "The conversation state was lost. Please send your phone number again (or send /start to restart).",
  sysRequestLoginCodeFail:
    "⚠️ The login code request could not be completed. Check your phone number and try again later, or send /start to restart.",
  sysRequestCodeRejected24h:
    "⌛ Too many requests: my.telegram.org has temporarily limited this phone number. The limit applies to the number itself — retrying will not help. Please try again in about a day.",
  sysServerBusy: "⚠️ The server is busy. Please try again later.",
  sysPipelineFail:
    "⚠️ The application could not be completed. Please try again later, or send /start to restart.",
  sysLanguageHelp: "✅ 语言已切换 / Language switched：{{language}}",
  sysLanguageNameZh: "中文",
  sysLanguageNameEn: "English",
  sysTitleInvalid: "Invalid App title: please send 1-32 characters.",
  sysDescriptionInvalid: "Invalid App description: please send 1-200 characters.",
  sysGateBanTriggered: "⚠️ Verification failed 3 times in a row. Please try again in 30 minutes.",
  sysGateBanActive: "⚠️ Too many failed attempts. Please try again in about {{minutes}} minutes.",
  sysCancelled: "❌ Operation cancelled.",
};

/**
 * 按语言组装运行期系统提示（配置覆盖 > 内置默认；带参数条目渲染 {{var}} 模板）。
 * 文案为空串时函数/字符串照实返回空串，由调用点按「不发送」处理。
 */
export function resolveTgApiSystemTexts(cfg: TgApiBotConfig, locale: string): TgApiSystemTexts {
  const texts = resolveTgApiTexts(cfg, locale);
  const languageName = (current: string) =>
    current === "zh" ? texts.sysLanguageNameZh : texts.sysLanguageNameEn;
  return {
    networkRetry: texts.sysNetworkRetry,
    unlockNetworkRetry: texts.sysUnlockNetworkRetry,
    unlockPersistFail: texts.sysUnlockPersistFail,
    switchedToStars: texts.sysSwitchedToStars,
    methodMissing: texts.sysMethodMissing,
    methodUnavailable: texts.sysMethodUnavailable,
    methodConfigInvalid: texts.sysMethodConfigInvalid,
    starsNotConfigured: texts.sysStarsNotConfigured,
    starsInvoiceHint: (amount) => renderMenuTemplate(texts.sysStarsInvoiceHint, { amount }),
    starsInvoicePending: texts.sysStarsInvoicePending,
    sessionLost: texts.sysSessionLost,
    requestLoginCodeFail: () => texts.sysRequestLoginCodeFail,
    requestCodeRejected24h: texts.sysRequestCodeRejected24h,
    serverBusy: texts.sysServerBusy,
    pipelineFail: () => texts.sysPipelineFail,
    languageHelp: (current) => renderMenuTemplate(texts.sysLanguageHelp, { language: languageName(current) }),
    titleInvalid: texts.sysTitleInvalid,
    descriptionInvalid: texts.sysDescriptionInvalid,
    gateBanTriggered: texts.sysGateBanTriggered,
    gateBanActive: (minutes) => renderMenuTemplate(texts.sysGateBanActive, { minutes }),
    cancelled: texts.sysCancelled,
  };
}

/** 内置中文文案（v2.2.2 起全量默认值：/skip 指令已移除，APP 参数用预配置或默认值） */
export const TGAPI_TEXTS_ZH: TgApiBotTexts = {
  start: [
    "💀 欢迎使用 API 生成机器人！\n\n",
    "本机器人可为您自己的 Telegram 账号自动生成 api_id 和 api_hash。\n\n",
    "👇 请选择下面的方式之一：",
  ].join(""),
  unlockPrompt:
    "🔒 本机器人仅对已解锁用户开放。\n\n首次使用请先完成授权验证：点击下方按钮开始。",
  unlockCodePrompt: "🔑 请输入解锁验证码完成验证：",
  gateButton: "🔐 授权认证",
  askPhone:
    "📱 请发送你的 Telegram 手机号（国际格式，如 +8613800138000）\n\n任意阶段发送 /start 可重新开始",
  afterRecvdCode: [
    "收到！\n",
    "现在请发送你从 Telegram 收到的登录码！\n\n",
    "该验证码仅用于从 my.telegram.org 获取 APP ID\n\n",
    "任意阶段发送 /start 可重新开始",
  ].join(""),
  beforeSuccLogin: "已收到验证码，正在提交 my.telegram.org ...",
  erredPage: "⚠️ API 创建未能完成，请稍后重试，或发送 /start 重新开始。",
  invalidCode: "抱歉，输入内容似乎不是有效的 Telegram 网页登录码",
  invalidPhone: "抱歉，输入内容似乎不是有效的手机号",
  invalidPhoneFormat: "📱 手机号格式错误：请输入以 + 开头的国际格式号码（如 +8613800138000）",
  askAppTitle: "✏️ 请发送 APP 名称（App title，1-32 个字符）。\n当前默认：{default}\n\n任意阶段发送 /start 可重新开始",
  askAppDescription: "📝 请发送 APP 描述（App description，1-200 个字符）。\n当前默认：{default}\n\n任意阶段发送 /start 可重新开始",
  helpText:
    "🆘 使用帮助：\n\n" +
    "🗝 创建 API — 为你的 Telegram 账号自动生成 api_id 和 api_hash\n" +
    "🗂 我的 API — 查看已创建的 api_id 与 api_hash\n" +
    "📱 设置平台 — 选择创建 APP 时的平台（Android/iOS/桌面端等）\n" +
    "✅ 语言 — 中文/English 切换\n" +
    "✏️ 设置Title / 📝 设置Description — 自定义 APP 名称与描述\n" +
    "🎫 客服支持 — 联系管理员获取人工支持",
  supportText: "🎫 如需人工支持，请联系管理员。",
  unknownInputHint: "🤔 请使用下方键盘按钮或发送指令；发送 /start 重新显示主菜单。",
  askPlatform: "📱 请选择创建 APP 时使用的平台：",
  platformSet: "✅ APP 平台已设置为 {{platform}}，创建 API 时将使用。",
  titleSet: "✅ APP 名称已设置为：{{title}}",
  descriptionSet: "✅ APP 描述已设置为：{{description}}",
  alreadyCreated: "✅ 你的 api_id 和 api_hash 已创建，点击键盘「🗂 我的 API」查看。",
  myApiEmpty: "💎 你还没有创建 API。\n\n点击 🗝 创建API 开始申请。",
  myApiResult: "🎉 API 创建成功！\n📞 号码：{{phone}}\n🆔 api_id：{{api_id}}\n🔑 api_hash：{{api_hash}}",
  contactAtMenu: "📱 请先点击键盘「🗝 创建 API」，机器人会向你请求手机号授权。",
  loginRejected:
    "⚠️ 登录未能完成，请检查验证码后重新点击「🗝 创建 API」，或发送 /start 返回主键盘。",
  shareContactLabel: "📱 共享我的手机号",
  cancelLabel: "❌ 取消",
  // v4.0.9 原先硬编码的运行期文案（中文默认值，与 v4.0.8 内联文案逐字一致）
  groupStartHint: "🗝 请在私聊中完成：点击下方按钮打开与我的私聊，发送 /start 开始。",
  openChatButton: "🗝 打开私聊",
  gateGroupHint:
    "🔐 授权认证需要在私聊中完成：点击下方按钮打开与我的私聊，发送 /start 开始。",
  gatePrivateButton: "🔐 私聊我完成授权认证",
  alreadyAuthorized: "已完成授权认证",
  platformHint:
    "📱 请展开「设置平台」子菜单选择平台（每行 2 个共 8 个平台按钮）；选中平台用于创建 APP 时提交。",
  languageSwitchFailed: "⚠️ 暂时无法切换语言，请稍后重试。",
  unknownFunc: "⚠️ 未知的 TGAPI 功能：{{func}}",
  phoneFormatExhausted: "{{text}}\n\n已连续 3 次手机号格式错误，请发送 /start 重新开始。",
  paymentInvalid: "无效的支付请求",
  backButton: "← 返回主键盘",
  appResult: "🎉 API 创建成功！\n📞 号码：{{phone}}\n🆔 api_id：{{api_id}}\n🔑 api_hash：{{api_hash}}",
  appAlreadyApplied:
    "⚠️ 该号码已申请过API\n📞 号码：{{phone}}\n🆔 api_id：{{api_id}}\n🔑 api_hash：{{api_hash}}",
  appCreateFailed: "my.telegram.org APP 抓取/创建失败",
  platformLabelAndroid: "Android",
  platformLabelIos: "iOS",
  platformLabelWp: "Windows Phone",
  platformLabelBb: "BlackBerry",
  platformLabelDesktop: "桌面端",
  platformLabelWeb: "Web",
  platformLabelUbp: "Ubiquitous",
  platformLabelOther: "其他",
  // v4.0.8 客服支持 / 用户反馈（工单）文案默认值（中文）
  ...flattenSupportTexts(SUPPORT_TEXT_DEFAULTS),
  // v4.0.9 运行期系统提示（中文默认值）
  ...TGAPI_SYSTEM_TEXTS_ZH,
};

/** 内置英文文案（与中文同结构全量默认值） */
export const TGAPI_TEXTS_EN: TgApiBotTexts = {
  start: [
    "💀 Welcome to the API Generator Bot!\n\n",
    "This bot automatically generates api_id and api_hash for your own Telegram account.\n\n",
    "👇 Please choose one of the options below:",
  ].join(""),
  unlockPrompt:
    "🔒 This bot is only available to unlocked users.\n\n" +
    "First time here? Tap the button below to start authorization.",
  unlockCodePrompt: "🔑 Please send your unlock code to complete verification:",
  gateButton: "🔐 Authorize",
  askPhone:
    "📱 Please send your Telegram phone number in international format, e.g. +14155552671\n\n" +
    "/start at any stage to restart",
  afterRecvdCode: [
    "I see!\n",
    "now please send the Telegram code that you received from Telegram!\n\n",
    "this code is only used for the purpose of getting the APP ID from my.telegram.org\n\n",
    "/start at any stage to restart",
  ].join(""),
  beforeSuccLogin: "Code received. Submitting to my.telegram.org ...",
  erredPage:
    "⚠️ API creation could not be completed. Please try again later, or send /start to restart.",
  invalidCode:
    "sorry, but the input does not seem to be a valid Telegram Web-Login code",
  invalidPhone:
    "sorry, but the input does not seem to be a valid phone number",
  invalidPhoneFormat:
    "📱 Invalid phone format: please send a number starting with + in international format (e.g. +14155552671)",
  askAppTitle:
    "✏️ Please send the App title (1-32 characters).\n" +
    "Current default: {default}\n\n/start at any stage to restart",
  askAppDescription:
    "📝 Please send the App description (1-200 characters).\n" +
    "Current default: {default}\n\n/start at any stage to restart",
  helpText:
    "🆘 How to use:\n\n" +
    "🗝 Create API — automatically generate api_id and api_hash for your Telegram account\n" +
    "🗂 My API — view your created api_id and api_hash\n" +
    "📱 Set Platform — choose the platform for your APP (Android/iOS/Desktop/…)\n" +
    "✅ Language — switch between 中文/English\n" +
    "✏️ Set Title / 📝 Set Description — customize your APP title and description\n" +
    "🎫 Support — contact the admin for human support",
  supportText: "🎫 For human support, please contact the admin.",
  unknownInputHint:
    "🤔 Please use the keyboard buttons below or send a command; send /start to show the main menu again.",
  askPlatform: "📱 Choose the platform for your APP:",
  platformSet: "✅ App platform set to {{platform}}; it will be used when creating your API.",
  titleSet: "✅ App title set to: {{title}}",
  descriptionSet: "✅ App description set to: {{description}}",
  alreadyCreated:
    "✅ Your api_id and api_hash have already been created. Tap 🗂 My API on the keyboard to view them.",
  myApiEmpty: "💎 You haven't created an API yet.\n\nTap 🗝 Create API to start.",
  myApiResult: "🎉 API created successfully!\n📞 Number: {{phone}}\n🆔 api_id: {{api_id}}\n🔑 api_hash: {{api_hash}}",
  contactAtMenu:
    "📱 Please tap 🗝 Create API first; the bot will request your phone number there.",
  loginRejected:
    "⚠️ Login could not be completed. Check the code and tap 🗝 Create API to retry, or send /start for the main menu.",
  shareContactLabel: "📱 Share my phone number",
  cancelLabel: "❌ Cancel",
  // v4.0.9 原先硬编码的运行期文案（英文默认值）
  groupStartHint: "🗝 Please continue in a private chat: tap the button below, then send /start.",
  openChatButton: "🗝 Open private chat",
  gateGroupHint:
    "🔐 Authorization must be completed in a private chat: tap the button below to open a chat with me, then send /start.",
  gatePrivateButton: "🔐 Authorize in private chat",
  alreadyAuthorized: "Already authorized",
  platformHint:
    "📱 Please open the 📱 Set Platform submenu to pick a platform (8 options, 2 per row).",
  languageSwitchFailed: "⚠️ Language could not be switched right now. Please try again later.",
  unknownFunc: "⚠️ Unknown TGAPI function: {{func}}",
  phoneFormatExhausted:
    "{{text}}\n\nThe phone number format was wrong 3 times in a row. Please send /start to restart.",
  paymentInvalid: "Invalid payment request",
  backButton: "← Back",
  appResult: "🎉 API created successfully!\n📞 Number: {{phone}}\n🆔 api_id: {{api_id}}\n🔑 api_hash: {{api_hash}}",
  appAlreadyApplied:
    "⚠️ This phone number has already applied for an API\n📞 Number: {{phone}}\n🆔 api_id: {{api_id}}\n🔑 api_hash: {{api_hash}}",
  appCreateFailed: "my.telegram.org APP fetch/creation failed",
  platformLabelAndroid: "Android",
  platformLabelIos: "iOS",
  platformLabelWp: "Windows Phone",
  platformLabelBb: "BlackBerry",
  platformLabelDesktop: "Desktop",
  platformLabelWeb: "Web",
  platformLabelUbp: "Ubiquitous",
  platformLabelOther: "Other",
  // v4.0.8 客服支持 / 用户反馈（工单）文案默认值（英文）
  ...flattenSupportTexts(SUPPORT_TEXT_DEFAULTS_EN),
  // v4.0.9 运行期系统提示（英文默认值）
  ...TGAPI_SYSTEM_TEXTS_EN,
};

export interface TgApiBotConfig {
  enabled: boolean;
  /** 解锁方式：captcha=外部 API 验证码（复用验证方式库 code_api）；stars=Telegram 星星支付 */
  unlockMode: TgApiUnlockMode;
  /** captcha 模式：使用的验证方式 id（verification_methods.id，type=code_api） */
  verificationMethodId?: number;
  /** stars 模式：解锁星星数量（XTR，整数） */
  starsAmount?: number;
  /** stars 模式：发票标题 */
  starsTitle?: string;
  /** 原 Config.APP_TITLE（APP 创建参数；用户经设置Title 预配置时优先使用） */
  appTitle: string;
  /** 原 Config.APP_SHORT_NAME */
  appShortName: string;
  /** 原 Config.APP_URL */
  appUrl: string;
  /** 原 Config.APP_PLATFORM（管理端勾选；用户未预配置平台时随机选一提交） */
  appPlatforms: string[];
  /** 原 Config.APP_DESCRIPTION（APP 创建参数；用户经设置Description 预配置时优先使用） */
  appDescription: string;
  /** 原 Config.FOOTER_TEXT */
  footerText: string;
  /**
   * 按语言文案覆盖（v2.1.7：texts.zh / texts.en；旧版扁平字符串键自动按 zh 迁移）。
   * v4.0.9：允许追加任意语言 key（de 等），缺失翻译按英文处理；显式空串 = 该条不发送。
   */
  texts?: { zh?: Partial<TgApiBotTexts>; en?: Partial<TgApiBotTexts>; [locale: string]: Partial<TgApiBotTexts> | undefined };
  /**
   * v2.2.0 自定义键盘（ReplyKeyboard 对话流程）配置 —— 可附加属性，与生效模式解耦：
   * 配置保留不清除，是否生效由 interfaceMode 决定（v2.2.6）。
   */
  customKeyboard?: CustomKeyboardConfig;
  /**
   * v2.2.6 生效模式（内嵌按钮 ⇄ 自定义键盘 checkbox 单选）：保存并部署后正式生效。
   * 缺省（旧数据）时由 tgApiInterfaceMode() 按 customKeyboard 有无推断（旧语义兼容）。
   */
  interfaceMode?: "inline" | "keyboard";
}

/**
 * TGAPI 界面生效模式全站唯一判断源（v2.2.6 解耦）：
 * - 显式 interfaceMode 存在时以它为准（customKeyboard 配置仅是附加属性，可保留但不生效）；
 * - 旧数据无 interfaceMode：按原语义 customKeyboard 非空 = 键盘模式，否则内嵌模式。
 * 运行端（handlers/tgapi.ts）与管理端（设计弹窗生效标签）共用，不再各自判断。
 */
export function tgApiInterfaceMode(cfg: Pick<TgApiBotConfig, "interfaceMode" | "customKeyboard">): "inline" | "keyboard" {
  if (cfg.interfaceMode === "inline" || cfg.interfaceMode === "keyboard") return cfg.interfaceMode;
  return cfg.customKeyboard ? "keyboard" : "inline";
}

/**
 * 默认 APP 创建参数（全部中性默认值，不携带任何第三方推广链接与署名；
 * footerText 默认空 = 结果消息不附加署名）。
 */
export const TGAPI_DEFAULT_APP: {
  appTitle: string;
  appShortName: string;
  appUrl: string;
  appPlatforms: string[];
  appDescription: string;
  footerText: string;
} = {
  appTitle: "usetgapibot",
  appShortName: "usetgapibot",
  appUrl: "https://www.telegram.org",
  appPlatforms: [...TGAPI_APP_PLATFORMS],
  appDescription: "My Telegram App",
  footerText: "",
};

/**
 * v2.1.10 垃圾默认值迁移（v2.1.9 及更早版本内置默认值携带原项目作者的
 * 推广链接/署名，且旧版表单会把默认值固化进 bots.config）——
 * 仅对逐字等于下列旧默认常量的值做确定性迁移，管理员自定义值一律不动。
 */
const LEGACY_GARBAGE_VALUES: Record<string, string> = {
  "https://telegram.dog/UseTGxBot": TGAPI_DEFAULT_APP.appUrl,
  "created using https://telegram.dog/UseTGxBot": TGAPI_DEFAULT_APP.appDescription,
  "❤️ @SpEcHlDe": TGAPI_DEFAULT_APP.footerText,
};

/** 取配置字符串并迁移旧垃圾默认值（逐字相等才迁移） */
function pickMigratedString(value: unknown): string | undefined {
  const trimmed = typeof value === "string" && value.trim() ? value.trim() : undefined;
  if (trimmed === undefined) return undefined;
  return LEGACY_GARBAGE_VALUES[trimmed] ?? trimmed;
}

/** 文案覆盖字段的表单名 → TgApiBotTexts 键（管理后台按语言分组渲染/读取共用，全量可配置） */
export const TGAPI_TEXT_FIELD_KEYS = [
  { name: "start", label: "主键盘菜单消息（/start 与各操作后重新显示）" },
  { name: "unlockPrompt", label: "门禁提示（唯一门禁消息）" },
  { name: "unlockCodePrompt", label: "门禁输码提示（点击验证按钮后）" },
  { name: "gateButton", label: "门禁验证按钮文案" },
  { name: "askPhone", label: "手机号提示" },
  { name: "afterRecvdCode", label: "登录码提示" },
  { name: "beforeSuccLogin", label: "提交进度提示" },
  { name: "erredPage", label: "提交失败提示" },
  { name: "invalidCode", label: "登录码无效提示" },
  { name: "invalidPhone", label: "手机号无效提示" },
  { name: "invalidPhoneFormat", label: "手机号格式错误提示（非 + 开头）" },
  { name: "askAppTitle", label: "设置Title 提示（{default} = 默认名称）" },
  { name: "askAppDescription", label: "设置Description 提示（{default} = 默认描述）" },
  { name: "helpText", label: "帮助回复" },
  { name: "supportText", label: "客服支持回复" },
  { name: "unknownInputHint", label: "未知输入提示" },
  { name: "askPlatform", label: "平台选择提示" },
  { name: "platformSet", label: "平台设置确认（{{platform}}）" },
  { name: "titleSet", label: "Title 设置确认（{{title}}）" },
  { name: "descriptionSet", label: "Description 设置确认（{{description}}）" },
  { name: "alreadyCreated", label: "已创建过提示（创建API）" },
  { name: "myApiEmpty", label: "尚未创建提示（我的API）" },
  { name: "myApiResult", label: "我的API 结果（{{phone}}/{{api_id}}/{{api_hash}}）" },
  { name: "contactAtMenu", label: "主菜单层收到联系人提示" },
  { name: "loginRejected", label: "登录未完成提示" },
  { name: "shareContactLabel", label: "授权共享手机号按钮文案" },
  { name: "cancelLabel", label: "取消按钮文案" },
  // v4.0.9 原先硬编码的运行期文案（纳入可配置）
  { name: "groupStartHint", label: "群组内 /start 私聊引导" },
  { name: "openChatButton", label: "「打开私聊」按钮文案" },
  { name: "gateGroupHint", label: "群组内授权认证私聊引导" },
  { name: "gatePrivateButton", label: "「私聊完成授权认证」按钮文案" },
  { name: "alreadyAuthorized", label: "已授权用户再次点击授权的提示" },
  { name: "platformHint", label: "已创建后点击创建API的提示" },
  { name: "languageSwitchFailed", label: "语言切换失败提示" },
  { name: "unknownFunc", label: "未知功能提示（{{func}}）" },
  { name: "phoneFormatExhausted", label: "手机号格式连续错误提示（{{text}}）" },
  { name: "paymentInvalid", label: "支付请求无效提示" },
  { name: "backButton", label: "平台键盘返回按钮文案" },
  { name: "appResult", label: "申请成功消息（{{phone}}/{{api_id}}/{{api_hash}}）" },
  { name: "appAlreadyApplied", label: "已申请过 API 消息（{{phone}}/{{api_id}}/{{api_hash}}）" },
  { name: "appCreateFailed", label: "APP 抓取/创建失败原因" },
  { name: "platformLabelAndroid", label: "平台按钮 · Android" },
  { name: "platformLabelIos", label: "平台按钮 · iOS" },
  { name: "platformLabelWp", label: "平台按钮 · Windows Phone" },
  { name: "platformLabelBb", label: "平台按钮 · BlackBerry" },
  { name: "platformLabelDesktop", label: "平台按钮 · 桌面端" },
  { name: "platformLabelWeb", label: "平台按钮 · Web" },
  { name: "platformLabelUbp", label: "平台按钮 · Ubiquitous" },
  { name: "platformLabelOther", label: "平台按钮 · 其他" },
  // v4.0.8 客服支持 / 用户反馈（工单）全部消息文案（中英文各一框）
  ...SUPPORT_TEXT_FIELD_KEYS,
  // v4.0.9 运行期系统提示（原先硬编码，现纳入可配置）
  ...TGAPI_SYSTEM_TEXT_FIELD_KEYS,
] as const;

const TEXT_KEY_SET = new Set<string>(TGAPI_TEXT_FIELD_KEYS.map((item) => item.name));

/**
 * tgapi 配置段规范化：把未知来源的对象（bots.config JSON 解析结果）收敛为
 * 带完整默认值的 TgApiBotConfig。parseTgApiBotConfig（字符串入口）与 multi-runtime
 * （对象入口）共用，保证运行实例与管理后台读到同一份默认值。
 */
export function normalizeTgApiSection(tgapi: unknown): TgApiBotConfig {
  if (typeof tgapi !== "object" || tgapi === null) {
    return { enabled: false, unlockMode: "captcha", ...TGAPI_DEFAULT_APP };
  }
  const cfg = tgapi as Record<string, unknown>;
  // v2.3 星星解锁已移除：门禁固定验证码解锁（存量 stars 配置读取时强制归一，运行时星星分支不可达）
  const unlockMode: TgApiUnlockMode = "captcha";
  const platforms = Array.isArray(cfg.appPlatforms)
    ? (cfg.appPlatforms as unknown[])
        .filter(
          (item): item is string =>
            typeof item === "string" && TGAPI_APP_PLATFORMS.includes(item as (typeof TGAPI_APP_PLATFORMS)[number]),
        )
    : [];
  const stringValue = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;

  // 文案覆盖兼容：v2.1.6 扁平 texts（键→字符串）视为中文覆盖；v2.1.7 起 texts.zh / texts.en
  const rawTexts = typeof cfg.texts === "object" && cfg.texts !== null ? (cfg.texts as Record<string, unknown>) : {};
  let zhSource: Record<string, unknown> = {};
  let enSource: Record<string, unknown> = {};
  const zhNode = rawTexts.zh;
  const enNode = rawTexts.en;
  if (typeof zhNode === "object" && zhNode !== null) zhSource = zhNode as Record<string, unknown>;
  if (typeof enNode === "object" && enNode !== null) enSource = enNode as Record<string, unknown>;
  for (const [key, value] of Object.entries(rawTexts)) {
    if (key === "zh" || key === "en") continue;
    if (typeof value === "string" && value.trim() && TEXT_KEY_SET.has(key)) {
      zhSource[key] = value;
    }
  }
  // v4.0.9：显式空串保留（= 该条文案不发送），与机器人管理文案配置中心同语义
  const pickTexts = (source: Record<string, unknown>): Partial<TgApiBotTexts> | undefined => {
    const picked: Partial<TgApiBotTexts> = {};
    for (const item of TGAPI_TEXT_FIELD_KEYS) {
      const value = source[item.name];
      if (typeof value === "string") picked[item.name] = value;
    }
    return Object.keys(picked).length > 0 ? picked : undefined;
  };
  // v4.0.9：中文/英文之外的用户追加语言（语言 key 合法才保留）
  const extraLocales: Record<string, Partial<TgApiBotTexts>> = {};
  for (const [locale, node] of Object.entries(rawTexts)) {
    if (locale === "zh" || locale === "en" || !LOCALE_KEY_PATTERN.test(locale)) continue;
    if (typeof node !== "object" || node === null) continue;
    const picked = pickTexts(node as Record<string, unknown>);
    if (picked) extraLocales[locale] = picked;
  }

  return {
    enabled: cfg.enabled === true,
    unlockMode,
    verificationMethodId:
      typeof cfg.verificationMethodId === "number" && cfg.verificationMethodId > 0
        ? Math.floor(cfg.verificationMethodId)
        : undefined,
    starsAmount: undefined,
    starsTitle: undefined,
    // v2.1.10：读取时迁移旧垃圾默认值（运行实例与管理后台读到同一份干净配置）
    appTitle: pickMigratedString(cfg.appTitle) ?? TGAPI_DEFAULT_APP.appTitle,
    appShortName: pickMigratedString(cfg.appShortName) ?? TGAPI_DEFAULT_APP.appShortName,
    appUrl: pickMigratedString(cfg.appUrl) ?? TGAPI_DEFAULT_APP.appUrl,
    appPlatforms: platforms.length > 0 ? platforms : [...TGAPI_DEFAULT_APP.appPlatforms],
    appDescription: pickMigratedString(cfg.appDescription) ?? TGAPI_DEFAULT_APP.appDescription,
    footerText: pickMigratedString(cfg.footerText) ?? TGAPI_DEFAULT_APP.footerText,
    texts: {
      zh: pickTexts(zhSource),
      en: pickTexts(enSource),
      ...extraLocales,
    },
    // v2.2.0 自定义键盘（可附加属性：配置保留与否由表单语义决定，不再承载生效开关）
    customKeyboard: parseCustomKeyboardConfig(cfg.customKeyboard) ?? undefined,
    // v2.2.6 生效模式（显式值校验；旧数据 undefined → tgApiInterfaceMode 推断）
    interfaceMode:
      cfg.interfaceMode === "inline" || cfg.interfaceMode === "keyboard" ? cfg.interfaceMode : undefined,
  };
}

/**
 * 从 bots.config JSON 解析 tgapi 段（缺省字段全部回落默认值）。
 * 未启用 / JSON 异常时返回 enabled=false 的配置（multi-runtime 据此跳过 TGAPI 能力）。
 */
export function parseTgApiBotConfig(raw: string): TgApiBotConfig {
  let profile: unknown;
  try {
    profile = JSON.parse(raw);
  } catch (error) {
    console.error(`parseTgApiBotConfig: bots.config JSON 解析失败:`, error);
    return { enabled: false, unlockMode: "captcha", ...TGAPI_DEFAULT_APP };
  }
  if (typeof profile !== "object" || profile === null) {
    return { enabled: false, unlockMode: "captcha", ...TGAPI_DEFAULT_APP };
  }
  return normalizeTgApiSection((profile as { tgapi?: unknown }).tgapi);
}

/**
 * 组装某语言的对话文案：配置覆盖值（该语言）> 内置该语言默认文案
 *（v2.2.2 起全量字段，预填默认值；{{var}} 槽位在发送时按真实上下文渲染）。
 */
export function resolveTgApiTexts(cfg: TgApiBotConfig, locale: string): TgApiBotTexts {
  const overrides = cfg.texts?.[locale];
  // 英文及未配置的语言（非中文一律英文）：未配置取内置英文默认值；
  // 用户已配置的追加语言：未填写的条目依次取中文配置、中文默认值
  const useChineseFallback = locale !== "zh" && locale !== "en" && cfg.texts?.[locale] !== undefined;
  const fallbackOverrides = useChineseFallback ? cfg.texts?.zh : undefined;
  const builtin = locale === "zh" || useChineseFallback ? TGAPI_TEXTS_ZH : TGAPI_TEXTS_EN;
  const resolved = {} as TgApiBotTexts;
  for (const field of TGAPI_TEXT_FIELD_KEYS) {
    const key = field.name as keyof TgApiBotTexts;
    const own = overrides?.[key];
    const fallback = fallbackOverrides?.[key];
    // v4.0.9：显式空串 = 不发送；未配置 = 回落值或内置默认值
    resolved[key] = typeof own === "string" ? own : typeof fallback === "string" ? fallback : builtin[key];
  }
  return resolved;
}

/** 当前语言下的平台按钮文案表（值 → 名称；名称为空的平台按钮不显示） */
export function tgApiPlatformLabels(texts: TgApiBotTexts): Record<string, string> {
  const labels: Record<string, string> = {};
  const pairs: [string, string][] = [
    ["android", texts.platformLabelAndroid],
    ["ios", texts.platformLabelIos],
    ["wp", texts.platformLabelWp],
    ["bb", texts.platformLabelBb],
    ["desktop", texts.platformLabelDesktop],
    ["web", texts.platformLabelWeb],
    ["ubp", texts.platformLabelUbp],
    ["other", texts.platformLabelOther],
  ];
  for (const [value, label] of pairs) {
    if (label.trim()) labels[value] = label;
  }
  return labels;
}

/** TGAPI 机器人已配置文案的语言（中文/英文内置 + 管理端追加语言） */
export function supportedTgApiLocales(cfg: TgApiBotConfig): string[] {
  return [
    ...new Set([
      BOT_DEFAULT_LOCALE,
      BOT_SECONDARY_LOCALE,
      ...Object.keys(cfg.texts ?? {}).filter((locale) => LOCALE_KEY_PATTERN.test(locale)),
    ]),
  ];
}

/**
 * TGAPI 对话语言协商：与机器人 i18n 中间件同一协商器（会话已选语言 → from.language_code，
 * 仅命中已配置语言 → 非中文默认英文），wait() 返回的上下文不含 session，
 * 会话偏好由调用方经真实会话读取后传入。
 */
export function negotiateTgApiLang(
  cfg: TgApiBotConfig,
  remembered: string | undefined,
  languageCode: string | undefined | null,
): TgApiLang {
  return negotiateBotLocale({
    remembered,
    languageCode,
    supported: supportedTgApiLocales(cfg),
    // TGAPI 申请机器人沿用既有规则：非中文用户一律英文（仅已配置的追加语言例外）
    nonZhDefault: BOT_SECONDARY_LOCALE,
  });
}

/** 渲染 {default} 占位符（APP 名称/描述提示共用） */
export function renderTgApiTextTemplate(text: string, defaultValue: string): string {
  return text.replaceAll("{default}", defaultValue);
}

/**
 * 生成 my.telegram.org 的 APP_SHORT_NAME：优先采用管理员明确配置的短名称；
 * 配置不符合“字母开头、5–32 位字母数字”时，才从 APP_TITLE 派生兜底值。
 */
export function deriveTgApiShortName(appTitle: string, configuredShortName: string): string {
  const configured = configuredShortName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (/^[a-z][a-z0-9]{4,31}$/.test(configured)) return configured;
  const slug = appTitle.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const normalized = /^[a-z]/.test(slug) ? slug : `app${slug}`;
  if (normalized.length < 5) return "usetgapibot";
  return normalized.slice(0, 32);
}
