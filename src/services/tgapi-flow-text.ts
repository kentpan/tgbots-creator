/**
 * TGAPI 申请流程纯文本工具（v2.2.1）—— 无任何服务端依赖（grammy 类型仅 type-only）：
 *
 * 运行端（bot/handlers/tgapi.ts、tgapi-conversation.ts）与客户端仿真屏
 * （TGAPI「菜单和键盘」弹窗的自定义键盘流程仿真）共用同一实现，
 * 保证「部署后在 APP 中的展现界面和交互逻辑跟仿真屏完全一致」。
 *
 * - extractTgWebLoginCode：原 services/my-telegram-org.ts（extract_code_imn_ges 增强版）
 * - extractPhoneNumber / buildAppResultHTML / briefError：原 bot/handlers/tgapi.ts
 */

import type { MessageEntity } from "grammy/types";
import type { TgAppInfo } from "@/services/my-telegram-org";
import { htmlEscape } from "@/utils/html";

/**
 * Telegram Web 登录码提取（v3.0.6：按官方固定通知收敛）。
 *
 * 官方消息只有两种有效输入：
 *   1. 用户单独发登录码本身（从 Telegram 复制出来的那一小段）；
 *   2. 用户转发 Telegram 官方通知全文。
 *
 * 截图里的登录码是绿色代码块，即 Telegram 消息实体 `code`（块级为 `pre`）。
 * 转发会保留该实体，所以优先用实体切片提取，不依赖文案标签、不猜中文、不吃纯数字手输。
 * 若用户把全文当纯文本粘贴（实体丢失），再按固定文案 `This is your login code:` 的下一行提取。
 */
const TG_WEB_LOGIN_NOTICE = "This is your login code:";
const LOGIN_CODE_ENTITY_TYPES = new Set(["code", "pre"]);

function normalizeLoginCodeToken(raw: string, strict = false): string | null {
  const token = raw
    .trim()
    .replace(/^`+/, "")
    .replace(/`+$/, "")
    .trim();
  // 官方码是一整段不含空格的 token；长度限制只为防止误吞整段正文。
  if (!token || token.length < 4 || token.length > 64 || /\s/.test(token)) return null;
  // 任何路径都不接受中文标签或冒号前缀。
  if (/[：:]|[\u3400-\u9fff]/.test(token)) return null;
  // 单独发送时按官方码字符集收紧，避免把「登录码：12345」这种手输当码。
  if (strict && !/^[A-Za-z0-9_>+~=-]+$/.test(token)) return null;
  return token;
}

function fromCodeEntities(text: string, entities: MessageEntity[] | undefined): string | null {
  if (!entities?.length) return null;
  for (const entity of entities) {
    if (!LOGIN_CODE_ENTITY_TYPES.has(entity.type)) continue;
    const token = normalizeLoginCodeToken(
      text.slice(entity.offset, entity.offset + entity.length),
    );
    if (token) return token;
  }
  return null;
}

function fromFixedNoticeText(text: string): string | null {
  const index = text.indexOf(TG_WEB_LOGIN_NOTICE);
  if (index < 0) return null;
  // 固定文案后紧跟的唯一一段就是码；同行或下一行都能取到。
  const rest = text.slice(index + TG_WEB_LOGIN_NOTICE.length);
  const inline = rest.match(/^\s*([^\s]+)/);
  return inline?.[1] ? normalizeLoginCodeToken(inline[1]) : null;
}

export function extractTgWebLoginCode(
  messageText: string,
  entities?: MessageEntity[],
): string | null {
  const text = String(messageText ?? "").trim();
  if (!text) return null;
  // 1) 转发原文优先：用 Telegram 的 code/pre 实体精确定位绿色代码块里的码。
  const fromEntity = fromCodeEntities(text, entities);
  if (fromEntity) return fromEntity;
  // 2) 全文纯文本粘贴（实体丢失）：只认官方固定文案，不做中文标签兼容。
  const fromNotice = fromFixedNoticeText(text);
  if (fromNotice) return fromNotice;
  // 3) 单独发送登录码：必须是一整段 token；纯数字手输不再特殊兼容。
  const standalone = normalizeLoginCodeToken(text, true);
  if (!standalone || /^\d+$/.test(standalone)) return null;
  return standalone;
}

/**
 * 手机号归一化（管理端向导与机器人流程共用）：去空白/连字符/括号，
 * 校验国际格式 7-15 位数字，统一补 + 前缀。不合法返回 null。
 */
export function normalizeApplyPhone(raw: unknown): string | null {
  const phone = String(raw ?? "")
    .trim()
    .replace(/[\s()-]/g, "");
  if (!/^\+?\d{7,15}$/.test(phone)) return null;
  const digits = phone.replace(/^\+/, "");
  // E.164：国家代码不能以 0 开头，总位数 7-15。
  if (!digits || digits.startsWith("0")) return null;
  return `+${digits}`;
}

/**
 * get_phno_imn_ges 增强版：提取国际格式手机号。
 * 优先级：phone_number 实体片段（Telegram 已校验）＞ 联系人号码 ＞ 手输纯文本。
 * 手输只接受「整条消息就是一个手机号」，不在正文里捞号，避免把登录码或正文数字当手机号。
 */
export function extractPhoneNumber(
  messageText: string,
  entities: MessageEntity[] | undefined,
  contactPhone: string | null,
): string | null {
  if (entities && entities.length > 0) {
    for (const entity of entities) {
      if (entity.type === "phone_number") {
        const normalized = normalizeApplyPhone(
          messageText.slice(entity.offset, entity.offset + entity.length),
        );
        if (normalized) return normalized;
      }
    }
  }
  const fromContact = normalizeApplyPhone(contactPhone);
  if (fromContact) return fromContact;
  // 手输必须带 +；联系人卡片由 Telegram 提供，允许不带 + 的本地号码归一化。
  const manual = String(messageText ?? "").trim();
  if (!manual.startsWith("+")) return null;
  return normalizeApplyPhone(manual);
}

/**
 * 申请成功的唯一返回格式（v3.0.7：按需求收敛为四行，不再附加 MTProto/免责声明/footer）。
 * 仍走 HTML parse_mode，仅做转义，视觉上就是纯文本四行。
 */
export function buildAppResultHTML(phone: string, info: TgAppInfo): string {
  return [
    "🎉 API 申请成功！",
    `📞 号码：${htmlEscape(phone)}`,
    `🆔 api_id：${htmlEscape(info.appId)}`,
    `🔑 api_hash：${htmlEscape(info.apiHash)}`,
  ].join("\n");
}

/** TGAPI 机器人错误详情的终端截断长度（详细日志进 dev.log，用户侧截断展示） */
export function briefError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

/**
 * my.telegram.org / 代理网关错误的统一分类。
 * 用户侧只按这三类回固定文案：手机号格式、登录码错误、24h 风控；其余不回显接口原文。
 */
export type TgApiFlowErrorKind =
  | "phone-invalid"
  | "code-invalid"
  | "rate-limited"
  | "unknown";

export function classifyTgApiFlowError(error: unknown): TgApiFlowErrorKind {
  const text = briefError(error);
  if (/PHONE_NUMBER_INVALID|Invalid phone number|INVALID_PHONE|手机号(?:格式)?无效/i.test(text)) {
    return "phone-invalid";
  }
  if (/too many (?:tries|attempts)|FLOOD|风控|24\s*h|24\s*小时/i.test(text)) {
    return "rate-limited";
  }
  if (
    /PASSWORD_HASH_INVALID|CODE_INVALID|INVALID_CODE|Invalid code|incorrect code|验证码(?:错误|无效|过期)|登录码(?:错误|无效|过期)/i.test(
      text,
    )
  ) {
    return "code-invalid";
  }
  return "unknown";
}
