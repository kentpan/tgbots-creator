/**
 * 客服支持 / 用户反馈（v4.0.8）文案唯一注册表：
 *
 * 机器人发送的每一条客服支持消息文案都可编辑，默认值即产品默认文案（图示文案）。
 * - 普通机器人：bots.config.texts（管理端「机器人默认文案」配置中心，services/bot-messages.ts
 *   BOT_TEXT_DEFS 以 support_ 前缀登记同名字段）→ supportTextsFromBotTexts
 * - TGAPI 申请机器人：bots.config.tgapi.texts.zh/en（管理端「消息配置」中英文双语，
 *   services/tgapi-config.ts TgApiBotTexts 以 support 前缀驼峰登记同名字段）→
 *   supportTextsFromTgApiTexts
 *
 * 变量：{{id}} = 工单编号；{{text}} = 客服回复正文；{{user_id}} 等通用变量由发送处按上下文渲染。
 */

export interface SupportTexts {
  /** 客服支持消息标题（按钮触发时以按钮名称为标题；/support 指令触发时使用本项） */
  title: string;
  /** 客服支持消息正文（附「提交工单」「我的工单」内嵌按钮） */
  welcome: string;
  /** 「提交工单」内嵌按钮文案 */
  submitLabel: string;
  /** 「我的工单」内嵌按钮文案 */
  ticketsLabel: string;
  /** 提交工单提示（键盘只保留「取消」按钮，用户发送一条消息即提交） */
  prompt: string;
  /** 提交工单时键盘上的取消按钮文案 */
  cancelLabel: string;
  /** 取消提交后的回复 */
  cancelledText: string;
  /** 工单提交成功回复（{{id}} = 工单编号） */
  submittedText: string;
  /** 「我的工单」列表标题 */
  listTitle: string;
  /** 没有任何工单时的回复 */
  emptyText: string;
  /** 工单详情内「补充说明」按钮文案 */
  appendLabel: string;
  /** 工单详情内「关闭工单」按钮文案 */
  closeLabel: string;
  /** 工单详情内「返回我的工单」按钮文案 */
  backLabel: string;
  /** 补充说明提示（用户再发送一条消息追加到工单） */
  appendPrompt: string;
  /** 补充说明成功回复（{{id}} = 工单编号） */
  appendedText: string;
  /** 工单关闭回复（{{id}} = 工单编号） */
  closedText: string;
  /** 客服回复送达用户时的消息模板（{{id}} = 工单编号；{{text}} = 回复正文） */
  replyNotice: string;
  /** v4.0.9 以下为原先硬编码的运行期文案 */
  /** 客服支持未装配（运行时依赖缺失）时的回复 */
  unavailableText: string;
  /** 群组内点击客服支持入口时的私聊引导（随「打开私聊」按钮发送） */
  privateOnlyText: string;
  /** 「打开私聊」按钮文案（群内引导私聊） */
  openChatLabel: string;
  /** 客服回复送达消息底部「查看工单」按钮文案 */
  viewTicketLabel: string;
  /** 群内点击工单内嵌按钮时的弹窗提示 */
  privateOnlyNotice: string;
  /** 工单不存在或无权访问的回复 */
  notFoundText: string;
  /** 已关闭工单无法补充说明的回复 */
  ticketClosedText: string;
  /** 补充说明阶段工单已关闭/不存在的回复 */
  appendClosedText: string;
  /** 暂不支持的消息类型回复 */
  unsupportedTypeText: string;
  /** 工单状态名称 */
  statusOpen: string;
  statusReplied: string;
  statusClosed: string;
  /** 工单内容类型名称 */
  contentTypeText: string;
  contentTypePhoto: string;
  contentTypeVideo: string;
  contentTypeVideoNote: string;
  contentTypeAnimation: string;
  contentTypeAudio: string;
  contentTypeVoice: string;
  contentTypeDocument: string;
  contentTypeSticker: string;
  /** 工单列表行（{{id}}/{{status}}/{{time}}） */
  listLine: string;
  /** 工单列表按钮文案（{{id}}/{{status}}） */
  listButton: string;
  /** 工单详情标题（{{id}}/{{status}}/{{time}}） */
  detailHeader: string;
  /** 媒体工单摘要（{{type}} = 内容类型） */
  mediaSummary: string;
  /** 带说明的媒体工单摘要（{{type}}/{{text}}） */
  mediaSummaryWithText: string;
  /** 工单详情往来记录标题 */
  historyHeader: string;
  /** 往来记录 · 客服行（{{time}}/{{text}}） */
  staffLine: string;
  /** 往来记录 · 用户行（{{time}}/{{text}}） */
  userLine: string;
}

export type SupportTextKey = keyof SupportTexts;

export const SUPPORT_TEXT_KEYS: SupportTextKey[] = [
  "title",
  "welcome",
  "submitLabel",
  "ticketsLabel",
  "prompt",
  "cancelLabel",
  "cancelledText",
  "submittedText",
  "listTitle",
  "emptyText",
  "appendLabel",
  "closeLabel",
  "backLabel",
  "appendPrompt",
  "appendedText",
  "closedText",
  "replyNotice",
  "unavailableText",
  "privateOnlyText",
  "openChatLabel",
  "viewTicketLabel",
  "privateOnlyNotice",
  "notFoundText",
  "ticketClosedText",
  "appendClosedText",
  "unsupportedTypeText",
  "statusOpen",
  "statusReplied",
  "statusClosed",
  "contentTypeText",
  "contentTypePhoto",
  "contentTypeVideo",
  "contentTypeVideoNote",
  "contentTypeAnimation",
  "contentTypeAudio",
  "contentTypeVoice",
  "contentTypeDocument",
  "contentTypeSticker",
  "listLine",
  "listButton",
  "detailHeader",
  "mediaSummary",
  "mediaSummaryWithText",
  "historyHeader",
  "staffLine",
  "userLine",
];

/** 产品默认文案（图示交互逐字对齐） */
export const SUPPORT_TEXT_DEFAULTS: SupportTexts = {
  title: "客服支持",
  welcome: "有问题或遇到故障？提交工单，客服团队会直接在这里回复您。\n\n👇 请选择：",
  submitLabel: "➕ 提交工单",
  ticketsLabel: "🗂 我的工单",
  prompt: "📋 请用一条消息描述您的问题。\n可以发送文字、图片、视频、文件或语音。",
  cancelLabel: "❌ 取消",
  cancelledText: "✅ 已取消提交工单。",
  submittedText: "✅ 工单 #{{id}} 已提交，客服团队会直接在这里回复您。",
  listTitle: "🗂 我的工单",
  emptyText: "📋 你还没有提交过工单。",
  appendLabel: "✍️ 补充说明",
  closeLabel: "🔒 关闭工单",
  backLabel: "← 返回我的工单",
  appendPrompt: "✍️ 请发送要补充的内容（文字、图片、视频、文件或语音）。",
  appendedText: "✅ 补充内容已添加到工单 #{{id}}。",
  closedText: "🔒 工单 #{{id}} 已关闭。",
  replyNotice: "💬 客服回复（工单 #{{id}}）：\n\n{{text}}",
  // v4.0.9 原先硬编码的运行期文案（中文默认值）
  unavailableText: "⚠️ 客服支持暂不可用，请稍后重试。",
  privateOnlyText: "💬 客服支持请在与机器人的私聊中进行：点击下方按钮打开私聊后继续。",
  openChatLabel: "💬 打开私聊",
  viewTicketLabel: "📋 查看工单",
  privateOnlyNotice: "请在与机器人的私聊中操作",
  notFoundText: "⚠️ 工单不存在或无权访问。",
  ticketClosedText: "⚠️ 该工单已关闭，如仍有问题请提交新工单。",
  appendClosedText: "⚠️ 该工单已关闭或不存在，无法补充说明。",
  unsupportedTypeText: "⚠️ 暂不支持该消息类型，请发送文字、图片、视频、文件或语音。",
  statusOpen: "待回复",
  statusReplied: "已回复",
  statusClosed: "已关闭",
  contentTypeText: "文字",
  contentTypePhoto: "图片",
  contentTypeVideo: "视频",
  contentTypeVideoNote: "视频消息",
  contentTypeAnimation: "动图",
  contentTypeAudio: "音频",
  contentTypeVoice: "语音",
  contentTypeDocument: "文件",
  contentTypeSticker: "贴纸",
  listLine: "#{{id}} · {{status}} · {{time}}",
  listButton: "📋 #{{id}} {{status}}",
  detailHeader: "📋 工单 #{{id}} · {{status}}\n📝 {{time}}",
  mediaSummary: "（{{type}}）",
  mediaSummaryWithText: "（{{type}}：{{text}}）",
  historyHeader: "———— 往来记录 ————",
  staffLine: "💬 客服（{{time}}）：\n{{text}}",
  userLine: "🧑 你（{{time}}）：{{text}}",
};

/** 英文默认文案（TGAPI 申请机器人按用户语言 en 使用） */
export const SUPPORT_TEXT_DEFAULTS_EN: SupportTexts = {
  title: "Customer Support",
  welcome: "Have a question or ran into a problem? Submit a ticket and the support team will reply to you right here.\n\n👇 Please choose:",
  submitLabel: "➕ Submit a ticket",
  ticketsLabel: "🗂 My tickets",
  prompt: "📋 Please describe your issue in one message.\nYou can send text, a photo, a video, a file or a voice message.",
  cancelLabel: "❌ Cancel",
  cancelledText: "✅ Ticket submission cancelled.",
  submittedText: "✅ Ticket #{{id}} submitted. The support team will reply to you right here.",
  listTitle: "🗂 My tickets",
  emptyText: "📋 You have not submitted any tickets yet.",
  appendLabel: "✍️ Add details",
  closeLabel: "🔒 Close ticket",
  backLabel: "← Back to my tickets",
  appendPrompt: "✍️ Please send the details to add (text, photo, video, file or voice message).",
  appendedText: "✅ Your addition was added to ticket #{{id}}.",
  closedText: "🔒 Ticket #{{id}} has been closed.",
  replyNotice: "💬 Support reply (ticket #{{id}}):\n\n{{text}}",
  // v4.0.9 原先硬编码的运行期文案（英文默认值）
  unavailableText: "⚠️ Customer support is temporarily unavailable. Please try again later.",
  privateOnlyText: "💬 Customer support is available in a private chat with the bot: tap the button below to open one and continue.",
  openChatLabel: "💬 Open private chat",
  viewTicketLabel: "📋 View ticket",
  privateOnlyNotice: "Please do this in a private chat with the bot",
  notFoundText: "⚠️ Ticket not found or you do not have access to it.",
  ticketClosedText: "⚠️ This ticket is closed. If you still need help, please submit a new ticket.",
  appendClosedText: "⚠️ This ticket is closed or no longer exists, so details cannot be added.",
  unsupportedTypeText: "⚠️ This message type is not supported yet. Please send text, a photo, a video, a file or a voice message.",
  statusOpen: "Needs reply",
  statusReplied: "Replied",
  statusClosed: "Closed",
  contentTypeText: "Text",
  contentTypePhoto: "Photo",
  contentTypeVideo: "Video",
  contentTypeVideoNote: "Video message",
  contentTypeAnimation: "Animation",
  contentTypeAudio: "Audio",
  contentTypeVoice: "Voice",
  contentTypeDocument: "File",
  contentTypeSticker: "Sticker",
  listLine: "#{{id}} · {{status}} · {{time}}",
  listButton: "📋 #{{id}} {{status}}",
  detailHeader: "📋 Ticket #{{id}} · {{status}}\n📝 {{time}}",
  mediaSummary: "({{type}})",
  mediaSummaryWithText: "({{type}}: {{text}})",
  historyHeader: "———— Conversation history ————",
  staffLine: "💬 Support ({{time}}):\n{{text}}",
  userLine: "🧑 You ({{time}}): {{text}}",
};

/** TGAPI 申请机器人扁平文案键（TgApiBotTexts 字段名）：support + 字段名首字母大写 */
export type SupportFlatKey = `support${Capitalize<SupportTextKey>}`;

export type SupportFlatTexts = { [K in SupportFlatKey]: string };

export function toSupportFlatKey(key: SupportTextKey): SupportFlatKey {
  return `support${key.charAt(0).toUpperCase()}${key.slice(1)}` as SupportFlatKey;
}

/** SupportTexts → TGAPI 扁平键对象（内置默认值装配用） */
export function flattenSupportTexts(texts: SupportTexts): SupportFlatTexts {
  const flat = {} as SupportFlatTexts;
  for (const key of SUPPORT_TEXT_KEYS) flat[toSupportFlatKey(key)] = texts[key];
  return flat;
}

/** TGAPI 扁平键对象 → SupportTexts（缺失字段回落默认值） */
export function supportTextsFromFlat(
  flat: Partial<SupportFlatTexts> | undefined,
  locale: string,
): SupportTexts {
  const overrides: Partial<Record<SupportTextKey, unknown>> = {};
  for (const key of SUPPORT_TEXT_KEYS) overrides[key] = flat?.[toSupportFlatKey(key)];
  // v4.0.9：英文取英文默认值；其他语言（含用户追加语言）未填写时依次用中文配置、中文默认值
  return resolveSupportTexts(overrides, locale === "en" ? SUPPORT_TEXT_DEFAULTS_EN : SUPPORT_TEXT_DEFAULTS);
}

/** 普通机器人：按语言从文案注册表解析（key = support_<字段名>；空串 = 不发送） */
export function supportTextsFromResolver(resolve: (registryKey: string) => string): SupportTexts {
  const overrides: Partial<Record<SupportTextKey, unknown>> = {};
  for (const key of SUPPORT_TEXT_KEYS) overrides[key] = resolve(`support_${key}`);
  return resolveSupportTexts(overrides);
}

/**
 * 以默认值为底合并覆盖项：显式空串 = 不发送该条消息（保留空串语义），
 * undefined/缺失 = 未配置 → 使用默认值。
 */
export function resolveSupportTexts(
  overrides: Partial<Record<SupportTextKey, unknown>>,
  defaults: SupportTexts = SUPPORT_TEXT_DEFAULTS,
): SupportTexts {
  const merged = { ...defaults };
  for (const key of SUPPORT_TEXT_KEYS) {
    const value = overrides[key];
    if (typeof value === "string") merged[key] = value;
  }
  return merged;
}

/** 普通机器人：bots.config.texts（key = support_<字段名>，与 BOT_TEXT_DEFS 登记一致） */
export function supportTextsFromBotTexts(botTexts: Record<string, string> | undefined): SupportTexts {
  const overrides: Partial<Record<SupportTextKey, unknown>> = {};
  for (const key of SUPPORT_TEXT_KEYS) {
    overrides[key] = botTexts?.[`support_${key}`];
  }
  return resolveSupportTexts(overrides);
}

/** 管理端文案配置项标签（普通机器人「机器人默认文案」配置中心使用） */
export const SUPPORT_TEXT_LABELS: Record<SupportTextKey, { label: string; description: string }> = {
  title: {
    label: "客服支持 · 消息标题（/support 指令触发时）",
    description: "场景：用户发送 /support 指令时客服支持消息的标题；按钮触发时标题跟随按钮名称。置空 = 不显示标题行。",
  },
  welcome: {
    label: "客服支持 · 欢迎正文",
    description: "场景：用户点击「客服支持 / 用户反馈」按钮或发送 /support 时，机器人发送的客服支持消息正文，底部附「提交工单」「我的工单」按钮。支持变量 {{user_id}}、{{first_name}}。置空 = 只显示标题与按钮。",
  },
  submitLabel: {
    label: "客服支持 · 「提交工单」按钮文案",
    description: "场景：客服支持消息底部的「提交工单」内嵌按钮文字。",
  },
  ticketsLabel: {
    label: "客服支持 · 「我的工单」按钮文案",
    description: "场景：客服支持消息底部的「我的工单」内嵌按钮文字。",
  },
  prompt: {
    label: "客服支持 · 提交工单提示",
    description: "场景：用户点击「提交工单」后机器人发送的提示，此时键盘只保留「取消」按钮，用户发送一条消息（文字/图片/视频/文件/语音）即提交工单。",
  },
  cancelLabel: {
    label: "客服支持 · 提交工单时的取消按钮文案",
    description: "场景：提交工单阶段键盘上唯一按钮的文字，点击即取消提交。",
  },
  cancelledText: {
    label: "客服支持 · 取消提交回复",
    description: "场景：用户在提交工单阶段点击「取消」后的回复。置空 = 不回复。",
  },
  submittedText: {
    label: "客服支持 · 工单提交成功回复",
    description: "场景：用户发送工单内容后的回复。支持变量 {{id}}（工单编号）。置空 = 不回复。",
  },
  listTitle: {
    label: "客服支持 · 「我的工单」列表标题",
    description: "场景：用户点击「我的工单」时列表消息的标题行。",
  },
  emptyText: {
    label: "客服支持 · 没有工单时的回复",
    description: "场景：用户点击「我的工单」但尚未提交过任何工单时的回复。置空 = 不回复。",
  },
  appendLabel: {
    label: "客服支持 · 「补充说明」按钮文案",
    description: "场景：工单详情消息底部「补充说明」内嵌按钮文字，点击后可再发送一条消息追加到该工单。",
  },
  closeLabel: {
    label: "客服支持 · 「关闭工单」按钮文案",
    description: "场景：工单详情消息底部「关闭工单」内嵌按钮文字。",
  },
  backLabel: {
    label: "客服支持 · 「返回我的工单」按钮文案",
    description: "场景：工单详情消息底部返回按钮文字。",
  },
  appendPrompt: {
    label: "客服支持 · 补充说明提示",
    description: "场景：用户点击「补充说明」后机器人发送的提示，此时键盘只保留「取消」按钮。",
  },
  appendedText: {
    label: "客服支持 · 补充说明成功回复",
    description: "场景：用户发送补充内容后的回复。支持变量 {{id}}（工单编号）。置空 = 不回复。",
  },
  closedText: {
    label: "客服支持 · 工单关闭回复",
    description: "场景：用户在工单详情点击「关闭工单」后的回复。支持变量 {{id}}（工单编号）。置空 = 不回复。",
  },
  replyNotice: {
    label: "客服支持 · 客服回复送达消息",
    description: "场景：客服在管理后台「用户反馈」回复工单后，机器人发送到用户私聊的消息。支持变量 {{id}}（工单编号）、{{text}}（回复正文）。",
  },
  unavailableText: {
    label: "客服支持 · 客服支持未装配时的回复",
    description: "场景：客服支持 / 工单交互中的客服支持未装配时的回复。",
  },
  privateOnlyText: {
    label: "客服支持 · 群内点击时的私聊引导",
    description: "场景：用户在群组/频道内触发客服支持入口时机器人发送的私聊引导（工单的提交与查看仅限私聊）。置空 = 不发送。",
  },
  openChatLabel: {
    label: "客服支持 · 「打开私聊」按钮文案",
    description: "场景：群内私聊引导消息底部「打开私聊」内嵌按钮文字。",
  },
  viewTicketLabel: {
    label: "客服支持 · 「查看工单」按钮文案",
    description: "场景：客服在管理后台回复工单后，送达消息底部「查看工单」内嵌按钮文字。",
  },
  privateOnlyNotice: {
    label: "客服支持 · 群内点击工单按钮的弹窗提示",
    description: "场景：客服支持 / 工单交互中的群内点击工单按钮的弹窗提示。",
  },
  notFoundText: {
    label: "客服支持 · 工单不存在回复",
    description: "场景：客服支持 / 工单交互中的工单不存在回复。",
  },
  ticketClosedText: {
    label: "客服支持 · 已关闭工单无法补充的回复",
    description: "场景：客服支持 / 工单交互中的已关闭工单无法补充的回复。",
  },
  appendClosedText: {
    label: "客服支持 · 补充说明时工单已关闭的回复",
    description: "场景：客服支持 / 工单交互中的补充说明时工单已关闭的回复。",
  },
  unsupportedTypeText: {
    label: "客服支持 · 不支持的消息类型回复",
    description: "场景：客服支持 / 工单交互中的不支持的消息类型回复。",
  },
  statusOpen: {
    label: "客服支持 · 工单状态 · 待回复",
    description: "场景：工单尚未收到客服回复时展示的状态名称。",
  },
  statusReplied: {
    label: "客服支持 · 工单状态 · 已回复",
    description: "场景：客服支持 / 工单交互中的工单状态 · 已回复。",
  },
  statusClosed: {
    label: "客服支持 · 工单状态 · 已关闭",
    description: "场景：客服支持 / 工单交互中的工单状态 · 已关闭。",
  },
  contentTypeText: {
    label: "客服支持 · 内容类型 · 文字",
    description: "场景：客服支持 / 工单交互中的内容类型 · 文字。",
  },
  contentTypePhoto: {
    label: "客服支持 · 内容类型 · 图片",
    description: "场景：客服支持 / 工单交互中的内容类型 · 图片。",
  },
  contentTypeVideo: {
    label: "客服支持 · 内容类型 · 视频",
    description: "场景：客服支持 / 工单交互中的内容类型 · 视频。",
  },
  contentTypeVideoNote: {
    label: "客服支持 · 内容类型 · 视频消息",
    description: "场景：客服支持 / 工单交互中的内容类型 · 视频消息。",
  },
  contentTypeAnimation: {
    label: "客服支持 · 内容类型 · 动图",
    description: "场景：客服支持 / 工单交互中的内容类型 · 动图。",
  },
  contentTypeAudio: {
    label: "客服支持 · 内容类型 · 音频",
    description: "场景：客服支持 / 工单交互中的内容类型 · 音频。",
  },
  contentTypeVoice: {
    label: "客服支持 · 内容类型 · 语音",
    description: "场景：客服支持 / 工单交互中的内容类型 · 语音。",
  },
  contentTypeDocument: {
    label: "客服支持 · 内容类型 · 文件",
    description: "场景：客服支持 / 工单交互中的内容类型 · 文件。",
  },
  contentTypeSticker: {
    label: "客服支持 · 内容类型 · 贴纸",
    description: "场景：客服支持 / 工单交互中的内容类型 · 贴纸。",
  },
  listLine: {
    label: "客服支持 · 工单列表行（{{id}}/{{status}}/{{time}}）",
    description: "场景：客服支持 / 工单交互中的工单列表行（{{id}}/{{status}}/{{time}}）。",
  },
  listButton: {
    label: "客服支持 · 工单列表按钮文案（{{id}}/{{status}}）",
    description: "场景：客服支持 / 工单交互中的工单列表按钮文案（{{id}}/{{status}}）。",
  },
  detailHeader: {
    label: "客服支持 · 工单详情标题（{{id}}/{{status}}/{{time}}）",
    description: "场景：客服支持 / 工单交互中的工单详情标题（{{id}}/{{status}}/{{time}}）。",
  },
  mediaSummary: {
    label: "客服支持 · 媒体工单摘要（{{type}} = 内容类型）",
    description: "场景：客服支持 / 工单交互中的媒体工单摘要（{{type}} = 内容类型）。",
  },
  mediaSummaryWithText: {
    label: "客服支持 · 带说明的媒体工单摘要（{{type}}/{{text}}）",
    description: "场景：客服支持 / 工单交互中的带说明的媒体工单摘要（{{type}}/{{text}}）。",
  },
  historyHeader: {
    label: "客服支持 · 工单详情往来记录标题",
    description: "场景：客服支持 / 工单交互中的工单详情往来记录标题。",
  },
  staffLine: {
    label: "客服支持 · 往来记录 · 客服行（{{time}}/{{text}}）",
    description: "场景：客服支持 / 工单交互中的往来记录 · 客服行（{{time}}/{{text}}）。",
  },
  userLine: {
    label: "客服支持 · 往来记录 · 用户行（{{time}}/{{text}}）",
    description: "场景：客服支持 / 工单交互中的往来记录 · 用户行（{{time}}/{{text}}）。",
  },
};

/** TGAPI「消息配置」表单的客服支持文案字段（追加到 TGAPI_TEXT_FIELD_KEYS，中英文各一框） */
export const SUPPORT_TEXT_FIELD_KEYS: { name: SupportFlatKey; label: string }[] = SUPPORT_TEXT_KEYS.map((key) => ({
  name: toSupportFlatKey(key),
  label: SUPPORT_TEXT_LABELS[key].label.replace(/^客服支持 · /, ""),
}));
