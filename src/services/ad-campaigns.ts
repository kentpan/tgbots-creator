/**
 * 广告配置解析与校验（v4.0.3）：广告配置只承载广告本身的数据 ——
 * 标题 / 内容类型（纯文字、媒体+说明文案）/ 富文本内容（wangeditor HTML）/
 * 媒体件（≤9，上传到服务器存储，发布时直传 Telegram）/ 置顶开关 / 调度 /
 * 发布时段（开始-结束）与发布价格 / 佣金联盟开关与关联。
 * 发布账号（广告机器人）与目标会话（机器人登记群组）都不属于广告配置。
 */
import type {
  AdAllianceInput,
  AdButtonItem,
  AdCampaignInput,
  AdContentType,
  AdMediaItem,
  AdScheduleMode,
} from "@/database/operations";
import { richHtmlToPlainText, richHtmlToTelegramHtml } from "@/services/rich-html";

export const AD_TITLE_MAX_LENGTH = 120;
export const AD_TEXT_MAX_LENGTH = 4096;
export const AD_CAPTION_MAX_LENGTH = 1024;
export const AD_MEDIA_MAX_ITEMS = 9;
/** Bot API 上传限制：图片 10MB、视频 50MB */
export const AD_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const AD_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
/** 佣金联盟图标：仅图片（jpg/png/webp），≤2MB（图标不做直传，仅供管理端展示） */
export const AD_ICON_MAX_BYTES = 2 * 1024 * 1024;
export const AD_ALLIANCE_NAME_MAX_LENGTH = 60;
export const AD_ALLIANCE_TEXT_MAX_LENGTH = 500;
/** 发布价格上限（元）：任意正数即可，超出 6 位防手滑 */
export const AD_PRICE_MAX = 999999;

/** v4.0.4 内嵌按钮约束（Bot API InlineKeyboard 上限：总 100 个按钮，实用约束更紧） */
export const AD_BUTTON_MAX_ROWS = 8;
export const AD_BUTTON_MAX_PER_ROW = 4;
export const AD_BUTTON_TEXT_MAX = 64;

export const AD_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const AD_VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/x-matroska"] as const;

/** 媒体在管理端/仿真屏的访问地址（StorageDriver 经 /api/media/<key> 公开） */
export function adMediaUrl(key: string): string {
  return `/api/media/${key}`;
}

/** 把管理端 datetime-local 的北京时间（UTC+8，无夏令时）转换为 UTC Date。 */
export function parseBeijingDateTime(raw: string): Date | null {
  const value = raw.trim();
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!match) {
    const direct = new Date(value);
    return Number.isNaN(direct.getTime()) ? null : direct;
  }
  const date = new Date(`${match[1]}T${match[2]}:${match[3] ?? "00"}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 校验上传媒体件（类型/大小/键合法性），通过则返回规范化媒体项 */
export function buildAdMediaItem(input: {
  contentType: string;
  size: number;
  key: string;
  name: string;
}): { item: AdMediaItem | null; error: string | null } {
  const type = input.contentType.toLowerCase().split(";")[0].trim();
  const key = input.key.trim();
  if (!key || !/^[\w.-]+(\/[\w.-]+)*$/.test(key)) {
    return { item: null, error: "媒体存储键不合法" };
  }
  if ((AD_PHOTO_TYPES as readonly string[]).includes(type)) {
    if (input.size > AD_PHOTO_MAX_BYTES) {
      return { item: null, error: `图片不能超过 10MB（当前 ${(input.size / 1024 / 1024).toFixed(1)}MB）` };
    }
    return { item: { type: "photo", key, name: input.name, size: input.size }, error: null };
  }
  if ((AD_VIDEO_TYPES as readonly string[]).includes(type)) {
    if (input.size > AD_VIDEO_MAX_BYTES) {
      return { item: null, error: `视频不能超过 50MB（当前 ${(input.size / 1024 / 1024).toFixed(1)}MB）` };
    }
    return { item: { type: "video", key, name: input.name, size: input.size }, error: null };
  }
  return { item: null, error: `不支持的媒体类型：${input.contentType}（仅 jpg/png/webp 图片与 mp4/mov/mkv 视频）` };
}

/** 解析媒体 JSON（编辑回填/保存载荷），非法条目报错定位序号 */
export function parseAdMediaJson(raw: string): { items: AdMediaItem[]; error: string | null } {
  if (!raw.trim()) return { items: [], error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { items: [], error: "媒体数据不合法" };
  }
  if (!Array.isArray(parsed)) return { items: [], error: "媒体数据不合法" };
  if (parsed.length > AD_MEDIA_MAX_ITEMS) {
    return { items: [], error: `媒体最多 ${AD_MEDIA_MAX_ITEMS} 件` };
  }
  const items: AdMediaItem[] = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const entry = parsed[index] as { type?: unknown; key?: unknown; name?: unknown; size?: unknown };
    const type = entry.type === "video" ? "video" : entry.type === "photo" ? "photo" : null;
    const key = typeof entry.key === "string" ? entry.key : "";
    if (!type || !key || !/^[\w.-]+(\/[\w.-]+)*$/.test(key)) {
      return { items: [], error: `第 ${index + 1} 件媒体数据不合法` };
    }
    items.push({
      type,
      key,
      name: typeof entry.name === "string" ? entry.name : key,
      size: Number(entry.size ?? 0),
    });
  }
  return { items, error: null };
}

/**
 * v4.0.4 内嵌按钮编辑语法（沿用项目 v4.0.0/v4.0.1 的既定写法）：
 * 每行一个按钮行；行内多个按钮用 `;;` 分隔；每个按钮写作「按钮文字 | 链接」。
 * @username 自动归一为 https://t.me/username；无 scheme 的裸域名补 https://。
 */
export function parseAdButtonsText(
  raw: string,
): { rows: AdButtonItem[][]; error: string | null } {
  const text = raw.trim();
  if (!text) return { rows: [], error: null };
  const rows: AdButtonItem[][] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    if (rows.length >= AD_BUTTON_MAX_ROWS) {
      return { rows: [], error: `按钮最多 ${AD_BUTTON_MAX_ROWS} 行（当前 ${lines.filter(Boolean).length} 行）` };
    }
    const buttons: AdButtonItem[] = [];
    for (const part of line.split(";;")) {
      const piece = part.trim();
      if (!piece) continue;
      if (buttons.length >= AD_BUTTON_MAX_PER_ROW) {
        return { rows: [], error: `第 ${index + 1} 行按钮数超过每行上限 ${AD_BUTTON_MAX_PER_ROW} 个` };
      }
      const separator = piece.lastIndexOf("|");
      if (separator <= 0 || separator >= piece.length - 1) {
        return { rows: [], error: `第 ${index + 1} 行「${piece}」格式不合法，请写作「按钮文字 | https://链接」` };
      }
      const label = piece.slice(0, separator).trim();
      let url = piece.slice(separator + 1).trim();
      if (!label) {
        return { rows: [], error: `第 ${index + 1} 行「${piece}」缺少按钮文字` };
      }
      if (label.length > AD_BUTTON_TEXT_MAX) {
        return { rows: [], error: `第 ${index + 1} 行按钮文字不能超过 ${AD_BUTTON_TEXT_MAX} 字` };
      }
      if (url.startsWith("@")) {
        url = `https://t.me/${url.slice(1)}`;
      } else if (!/^(https?:\/\/|tg:\/\/)/i.test(url)) {
        url = `https://${url}`;
      }
      if (!/^(https?:\/\/[^\s]+|tg:\/\/[^\s]+)$/i.test(url)) {
        return { rows: [], error: `第 ${index + 1} 行「${label}」的链接不合法（仅支持 http(s):// 或 tg://）` };
      }
      buttons.push({ text: label, url });
    }
    if (buttons.length > 0) rows.push(buttons);
  }
  return { rows, error: null };
}

/** 内嵌按钮行列 → 编辑语法文本（编辑回填） */
export function adButtonsToText(rows: AdButtonItem[][]): string {
  return rows
    .map((row) => row.map((button) => `${button.text} | ${button.url}`).join(" ;; "))
    .join("\n");
}

/** 校验并规范化广告配置；返回错误文案或规范化后的输入。 */
export function buildAdCampaignInput(input: {
  title: string;
  contentType: string;
  contentHtml: string;
  mediaJson: string;
  pin: boolean;
  buttonsText: string;
  scheduleMode: string;
  scheduledAtRaw: string;
  intervalMinutesRaw: string;
  enabled: boolean;
  startAtRaw: string;
  endAtRaw: string;
  priceRaw: string;
  allianceEnabled: boolean;
  allianceIdRaw: string;
}): { input: AdCampaignInput | null; error: string | null } {
  const title = input.title.trim();
  if (!title) return { input: null, error: "请填写广告名称" };
  if (title.length > AD_TITLE_MAX_LENGTH) {
    return { input: null, error: `广告名称不能超过 ${AD_TITLE_MAX_LENGTH} 字` };
  }
  const contentType: AdContentType = input.contentType === "media" ? "media" : "text";
  const contentHtml = input.contentHtml.trim();
  const plainLength = richHtmlToPlainText(contentHtml).length;

  const media = parseAdMediaJson(input.mediaJson);
  if (media.error) return { input: null, error: media.error };

  // —— v4.0.4 内嵌按钮（语法解析 + 相册互斥校验：Bot API 相册消息不携带 reply_markup） ——
  const buttons = parseAdButtonsText(input.buttonsText);
  if (buttons.error) return { input: null, error: buttons.error };
  if (buttons.rows.length > 0 && contentType === "media" && media.items.length > 1) {
    return {
      input: null,
      error: "Telegram 相册消息（2-9 件媒体）不支持内嵌按钮：请将媒体减少为 1 件，或清空内嵌按钮",
    };
  }

  if (contentType === "text") {
    if (plainLength === 0) return { input: null, error: "纯文字广告的内容不能为空" };
    if (plainLength > AD_TEXT_MAX_LENGTH) {
      return { input: null, error: `纯文字内容不能超过 ${AD_TEXT_MAX_LENGTH} 字（当前 ${plainLength} 字，发送前将按 Telegram 限制截断）` };
    }
  } else {
    if (media.items.length === 0) {
      return { input: null, error: "媒体+说明文案类型至少需要上传 1 件图片或视频" };
    }
    if (plainLength > AD_CAPTION_MAX_LENGTH) {
      return { input: null, error: `说明文案不能超过 ${AD_CAPTION_MAX_LENGTH} 字（当前 ${plainLength} 字）` };
    }
  }

  // —— v4.0.3 发布时段（北京时间，开始/结束均可独立留空 = 不限） ——
  let startAt: Date | null = null;
  let endAt: Date | null = null;
  if (input.startAtRaw.trim()) {
    startAt = parseBeijingDateTime(input.startAtRaw);
    if (!startAt) return { input: null, error: "发布开始时间格式不合法" };
  }
  if (input.endAtRaw.trim()) {
    endAt = parseBeijingDateTime(input.endAtRaw);
    if (!endAt) return { input: null, error: "发布结束时间格式不合法" };
  }
  if (startAt && endAt && endAt.getTime() <= startAt.getTime()) {
    return { input: null, error: "发布结束时间必须晚于开始时间" };
  }

  // —— v4.0.3 发布价格（元，可留空） ——
  let price: number | null = null;
  if (input.priceRaw.trim()) {
    price = Number(input.priceRaw);
    if (!Number.isFinite(price) || price < 0 || price > AD_PRICE_MAX) {
      return { input: null, error: `发布价格必须是 0-${AD_PRICE_MAX} 元的数字` };
    }
    price = Math.round(price * 100) / 100;
  }

  // —— v4.0.3 佣金联盟开关：开启则必须选择联盟（存在性由保存动作查库校验） ——
  const allianceEnabled = input.allianceEnabled;
  let allianceId: bigint | null = null;
  if (allianceEnabled) {
    if (!/^\d+$/.test(input.allianceIdRaw.trim())) {
      return { input: null, error: "开启佣金联盟后请选择已配置的联盟" };
    }
    allianceId = BigInt(input.allianceIdRaw.trim());
  }

  const scheduleMode: AdScheduleMode =
    input.scheduleMode === "once" || input.scheduleMode === "interval"
      ? input.scheduleMode
      : "manual";
  let scheduledAt: Date | null = null;
  let intervalMinutes: number | null = null;
  let nextRunAt: Date | null = null;
  if (scheduleMode !== "manual") {
    const scheduledAtRaw = input.scheduledAtRaw.trim();
    if (!scheduledAtRaw) return { input: null, error: "请选择定时发布时间" };
    scheduledAt = parseBeijingDateTime(scheduledAtRaw);
    if (!scheduledAt) return { input: null, error: "定时发布时间格式不合法" };
    if (scheduleMode === "interval") {
      const interval = Number(input.intervalMinutesRaw);
      if (!Number.isInteger(interval) || interval < 1 || interval > 43200) {
        return { input: null, error: "重复间隔必须是 1-43200 分钟" };
      }
      intervalMinutes = interval;
    }
    nextRunAt = scheduledAt;
  }

  return {
    input: {
      title,
      contentType,
      contentHtml,
      media: media.items,
      pin: input.pin,
      buttons: buttons.rows,
      scheduleMode,
      scheduledAt,
      intervalMinutes,
      nextRunAt,
      enabled: input.enabled,
      startAt,
      endAt,
      price,
      allianceEnabled,
      allianceId,
    },
    error: null,
  };
}

/** 定时发布后的下一次运行时间：单次任务置空，间隔任务按当前时间顺延。 */
export function nextAdRunAt(
  scheduleMode: AdScheduleMode,
  intervalMinutes: number | null,
  from: Date,
): Date | null {
  if (scheduleMode !== "interval") return null;
  if (intervalMinutes === null || intervalMinutes < 1) return null;
  return new Date(from.getTime() + intervalMinutes * 60_000);
}

/** 校验佣金联盟图标（仅图片，≤2MB），通过返回规范化后的存储键信息 */
export function buildAllianceIconItem(input: {
  contentType: string;
  size: number;
  key: string;
  name: string;
}): { item: { key: string; name: string; size: number } | null; error: string | null } {
  const type = input.contentType.toLowerCase().split(";")[0].trim();
  const key = input.key.trim();
  if (!key || !/^[\w.-]+(\/[\w.-]+)*$/.test(key)) {
    return { item: null, error: "图标存储键不合法" };
  }
  if (!(AD_PHOTO_TYPES as readonly string[]).includes(type)) {
    return { item: null, error: "联盟图标仅支持 jpg/png/webp 图片" };
  }
  if (input.size > AD_ICON_MAX_BYTES) {
    return {
      item: null,
      error: `联盟图标不能超过 2MB（当前 ${(input.size / 1024 / 1024).toFixed(1)}MB）`,
    };
  }
  return { item: { key, name: input.name, size: input.size }, error: null };
}

/** 校验并规范化佣金联盟配置（名称/图标/介绍/佣金/结算说明） */
export function buildAllianceInput(input: {
  name: string;
  iconKey: string;
  description: string;
  commissionType: string;
  commissionValueRaw: string;
  settlementInfo: string;
}): { input: AdAllianceInput | null; error: string | null } {
  const name = input.name.trim();
  if (!name) return { input: null, error: "请填写联盟名称" };
  if (name.length > AD_ALLIANCE_NAME_MAX_LENGTH) {
    return { input: null, error: `联盟名称不能超过 ${AD_ALLIANCE_NAME_MAX_LENGTH} 字` };
  }
  const iconKey = input.iconKey.trim();
  if (iconKey && !/^[\w.-]+(\/[\w.-]+)*$/.test(iconKey)) {
    return { input: null, error: "图标数据不合法" };
  }
  const description = input.description.trim();
  if (description.length > AD_ALLIANCE_TEXT_MAX_LENGTH) {
    return { input: null, error: `联盟介绍不能超过 ${AD_ALLIANCE_TEXT_MAX_LENGTH} 字` };
  }
  const commissionType = input.commissionType === "fixed" ? "fixed" : "rate";
  const value = Number(input.commissionValueRaw);
  if (!Number.isFinite(value) || value < 0) {
    return { input: null, error: "佣金必须是不小于 0 的数字" };
  }
  if (commissionType === "rate" && value > 100) {
    return { input: null, error: "佣金比例不能超过 100%" };
  }
  if (commissionType === "fixed" && value > AD_PRICE_MAX) {
    return { input: null, error: `固定佣金不能超过 ${AD_PRICE_MAX} 元` };
  }
  const settlementInfo = input.settlementInfo.trim();
  if (settlementInfo.length > AD_ALLIANCE_TEXT_MAX_LENGTH) {
    return { input: null, error: `结算说明不能超过 ${AD_ALLIANCE_TEXT_MAX_LENGTH} 字` };
  }
  return {
    input: {
      name,
      iconKey,
      description,
      commissionType,
      commissionValue: Math.round(value * 100) / 100,
      settlementInfo,
    },
    error: null,
  };
}

/** 佣金联盟展示文案：rate → 百分比；fixed → 固定金额（元） */
export function allianceCommissionLabel(alliance: {
  commissionType: string;
  commissionValue: number;
}): string {
  return alliance.commissionType === "fixed"
    ? `固定佣金 ${alliance.commissionValue} 元`
    : `佣金比例 ${alliance.commissionValue}%`;
}

/** HTML 文本实体转义（与 rich-html.ts 同规则；联盟头拼接用） */
function escapeAdText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 广告发布用 Telegram HTML（v4.0.3 与真实发布/仿真预览共用的同一条管道）：
 * 佣金联盟开启且已关联联盟时，消息头部携带联盟块（🤝 联盟名称 + 介绍）；
 * 未开启则输出普通广告内容（无任何联盟信息）。联盟块计入消息长度预算。
 */
export function buildAdTelegramHtml(
  campaign: {
    contentType: AdContentType;
    contentHtml: string;
    allianceEnabled: boolean;
    allianceId: bigint | null;
  },
  alliance: {
    name: string;
    description: string;
  } | null,
): string {
  const limit = campaign.contentType === "media" ? AD_CAPTION_MAX_LENGTH : AD_TEXT_MAX_LENGTH;
  let header = "";
  if (campaign.allianceEnabled && campaign.allianceId !== null && alliance) {
    const lines = [`🤝 <b>${escapeAdText(alliance.name)}</b>`];
    if (alliance.description.trim()) {
      lines.push(escapeAdText(alliance.description.trim()));
    }
    header = `${lines.join("\n")}\n\n`;
  }
  // 联盟头占用的可见长度从内容预算中扣除，保证总长不超 Telegram 限制
  const headerPlainLength = header.replace(/<[^>]+>/g, "").length;
  const contentLimit = Math.max(1, limit - headerPlainLength);
  const content = richHtmlToTelegramHtml(campaign.contentHtml, contentLimit);
  if (!header) return content;
  return content ? `${header}${content}` : header.trim();
}
