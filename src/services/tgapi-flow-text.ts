/**
 * TGAPI 申请流程纯文本工具（v2.2.1）—— 无任何服务端依赖（grammy 类型仅 type-only）：
 *
 * 运行端（bot/handlers/tgapi.ts、tgapi-conversation.ts）与客户端仿真屏
 * （TGAPI「菜单和键盘」弹窗的自定义键盘流程仿真）共用同一实现，
 * 保证「部署后在 APP 中的展现界面和交互逻辑跟仿真屏完全一致」。
 *
 * - extractTgWebLoginCode / extractPhoneNumber / normalizeApplyPhone：登录码与手机号提取
 * - buildAppResultHTML / briefError / classifyTgApiFlowError：结果渲染与错误分类
 */

import type { MessageEntity } from "grammy/types";
import type { TgAppInfo } from "@/services/my-telegram-org";
import { renderMenuTemplate } from "@/services/menu-config";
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

/** 登录码最终提交前统一过滤：只保留 [a-zA-Z0-9_]，空格/标点/中文全部剔除。 */
export function normalizeTgLoginCodeForUse(raw: unknown): string {
  return String(raw ?? "").replace(/[^a-zA-Z0-9_]/g, "");
}

function normalizeLoginCodeToken(raw: string): string | null {
  const token = normalizeTgLoginCodeForUse(raw);
  // 长度限制只为防止误吞整段正文；字符集已在 normalizeTgLoginCodeForUse 收敛。
  if (!token || token.length < 4 || token.length > 64) return null;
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
  // 固定文案后紧跟的第一行就是码；同行或下一行都能取到，行内空格由最终过滤清除。
  const rest = text.slice(index + TG_WEB_LOGIN_NOTICE.length);
  const line = rest.match(/^\s*([^\r\n]+)/);
  return line?.[1] ? normalizeLoginCodeToken(line[1]) : null;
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
  // 3) 单独发送登录码：按 [a-zA-Z0-9_] 过滤后作为最终提交值。
  return normalizeLoginCodeToken(text);
}

/**
 * 手机号归一化（管理端向导与机器人流程共用）：只保留 [0-9]，
 * 校验国际格式 7-15 位数字，统一补 + 前缀。不合法返回 null。
 */
export function normalizeApplyPhone(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/[^0-9]/g, "");
  // E.164：国家代码不能以 0 开头，总位数 7-15。
  if (!/^\d{7,15}$/.test(digits) || digits.startsWith("0")) return null;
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
  return normalizeApplyPhone(messageText);
}

/** 申请结果模板变量（{{phone}}/{{api_id}}/{{api_hash}}；值先做 HTML 转义再渲染） */
function appResultVars(phone: string, info: TgAppInfo): Record<string, string> {
  return {
    phone: htmlEscape(phone),
    api_id: htmlEscape(info.appId),
    api_hash: htmlEscape(info.apiHash),
  };
}

/**
 * 申请成功的唯一返回格式（v3.0.7：按需求收敛为四行，不再附加 MTProto/免责声明/footer）。
 * v4.0.9：首行与字段标签来自可配置模板 appResult（{{phone}}/{{api_id}}/{{api_hash}}）；
 * 未传模板时使用内置中文四行（管理端仿真屏预览用）。仍走 HTML parse_mode，仅做转义。
 */
export function buildAppResultHTML(phone: string, info: TgAppInfo, template?: string): string {
  const vars = appResultVars(phone, info);
  if (template?.trim()) return renderMenuTemplate(template, vars);
  return [
    "🎉 API 创建成功！",
    `📞 号码：${vars.phone}`,
    `🆔 api_id：${vars.api_id}`,
    `🔑 api_hash：${vars.api_hash}`,
  ].join("\n");
}

/**
 * 该号码此前已申请过 API 的返回格式（凭据全部明文展示，不脱敏）。
 * 触发场景：my.telegram.org 抓取直接命中现有 APP（未走创建），或代理 send-code
 * 返回 already_applied。与 buildAppResultHTML 同构，仅首行标识不同（模板 appAlreadyApplied）。
 */
export function buildAlreadyAppliedHTML(phone: string, info: TgAppInfo, template?: string): string {
  const vars = appResultVars(phone, info);
  if (template?.trim()) return renderMenuTemplate(template, vars);
  return [
    "⚠️ 该号码已申请过API",
    `📞 号码：${vars.phone}`,
    `🆔 api_id：${vars.api_id}`,
    `🔑 api_hash：${vars.api_hash}`,
  ].join("\n");
}

/** TGAPI 机器人错误详情的终端截断长度（详细日志进 dev.log，用户侧截断展示） */
export function briefError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

/**
 * my.telegram.org / 面板代理错误的统一分类。
 * 上游失败原文可能含任意键名（如 Too many attempts / fields_id），按真实原文特征分类；
 * 用户侧只回固定中性文案，原始响应仅进服务端日志。
 * v4.0.6 新增 busy：网络/超时类基础设施故障（用户侧统一回「服务器繁忙，请稍后重试」）。
 */
export type TgApiFlowErrorKind =
  | "phone-invalid"
  | "code-invalid"
  | "rate-limited"
  | "busy"
  | "unknown";

export function classifyTgApiFlowError(error: unknown): TgApiFlowErrorKind {
  const text = briefError(error);
  // busy 必须最先判定：超时/网络错误的原文不会携带业务语义（PHONE_NUMBER_INVALID 等），
  // 但可能偶含状态码片段，避免被误分类为业务失败
  if (
    /timed? ?out|aborted|network|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|TLS|socket|terminated|reset by peer|temporarily unavailable/i.test(
      text,
    )
  ) {
    return "busy";
  }
  if (/PHONE_NUMBER_INVALID|Invalid phone number|INVALID_PHONE|手机号(?:格式)?无效/i.test(text)) {
    return "phone-invalid";
  }
  if (
    /too many (?:tries|attempts)|FLOOD|风控|24\s*h|24\s*小时|一天后|暂时限制|每日上限|已达.*上限|rate.?limit/i.test(
      text,
    )
  ) {
    return "rate-limited";
  }
  if (
    /PASSWORD_HASH_INVALID|CODE_INVALID|INVALID_CODE|Invalid code|incorrect code|Invalid confirmation code|验证码(?:错误|无效|过期)|登录码(?:错误|无效|过期)/i.test(
      text,
    )
  ) {
    return "code-invalid";
  }
  return "unknown";
}
