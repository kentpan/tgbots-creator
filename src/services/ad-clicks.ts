/**
 * 广告点击追踪（v4.0.3）：
 * 发布时把广告正文/说明文案里的 http(s) 链接改写为本系统跳转地址
 * `<api.base_url>/api/ads/click?t=<签名令牌>`；Telegram 用户点击链接 →
 * /api/ads/click 校验令牌 → 计入 ad_click_logs → 302 到原地址。
 *
 * - 令牌 = base64url(JSON{c:广告id,u:原链接}) + "." + HMAC-SHA256 签名：
 *   secret 存 app_settings（首次使用自动生成），令牌不可伪造、
 *   跳转目标不可篡改（服务端只跳签名内包含的 URL）。
 * - 基址取系统设置 api.base_url（管理后台「系统设置」维护）；
 *   未配置或指向 localhost/127.0.0.1（本机地址对 Telegram 用户不可达）时
 *   不改写链接（保留原链接直发，点击统计自然为 0）—— 不做静默兜底伪造数据。
 * - 点击日志不采集任何用户 PII，仅记录广告 id 与目标 URL。
 */
import { generateVerificationToken, hmacSha256Hex } from "@/utils/crypto";
import {
  getAppSetting,
  getCachedAppSettings,
  setAppSetting,
} from "@/database/operations";

export const AD_CLICK_SECRET_SETTING_KEY = "ads.click_secret";

/** 读取（或首次自动生成）点击令牌签名 secret；生成失败抛错，不静默降级。 */
export async function getOrCreateAdClickSecret(): Promise<string> {
  const existing = (await getAppSetting(AD_CLICK_SECRET_SETTING_KEY) ?? "").trim();
  if (existing) return existing;
  const secret = generateVerificationToken(48);
  await setAppSetting(AD_CLICK_SECRET_SETTING_KEY, secret);
  return secret;
}

/** 解析用于点击追踪的公网基址：http(s) 且非本机地址才可用；否则返回 null。 */
export async function resolveAdClickBaseUrl(): Promise<string | null> {
  const settings = await getCachedAppSettings();
  const raw = (settings["api.base_url"] ?? "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") {
    return null;
  }
  return raw;
}

interface AdClickPayload {
  campaignId: string;
  url: string;
}

function encodeAdClickPayload(payload: AdClickPayload): string {
  // 与 decodeAdClickPayload 一致的短键（c=广告 id，u=目标链接），令牌更紧凑
  const json = JSON.stringify({ c: payload.campaignId, u: payload.url });
  if (typeof Buffer !== "undefined" && Buffer.from) {
    return Buffer.from(json, "utf8").toString("base64url");
  }
  // Edge 形态（无 Buffer）：encodeURIComponent 保证非 ASCII 安全，
  // btoa 后转 base64url 字符集（-/_，去填充）—— 令牌进 URL 查询参数必须 URL 安全
  const bytes = encodeURIComponent(json).replace(
    /%([0-9A-F]{2})/g,
    (_, code) => String.fromCharCode(Number(`0x${code}`)),
  );
  return btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeAdClickPayload(encoded: string): AdClickPayload | null {
  try {
    let json: string;
    if (typeof Buffer !== "undefined" && Buffer.from) {
      json = Buffer.from(encoded, "base64url").toString("utf8");
    } else {
      json = decodeURIComponent(
        Array.prototype.map
          .call(atob(encoded), (char: string) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
          .join(""),
      );
    }
    const parsed = JSON.parse(json) as { c?: unknown; u?: unknown };
    const campaignId = typeof parsed.c === "string" && /^\d+$/.test(parsed.c) ? parsed.c : null;
    const url = typeof parsed.u === "string" && parsed.u ? parsed.u : null;
    if (!campaignId || !url) return null;
    return { campaignId, url };
  } catch {
    return null;
  }
}

/** 生成点击令牌（payload + "." + HMAC 签名，全部 URL 安全字符） */
export async function buildAdClickToken(
  campaignId: string,
  url: string,
  secret: string,
): Promise<string> {
  const payload = encodeAdClickPayload({ campaignId, url });
  const signature = await hmacSha256Hex(secret, payload);
  return `${payload}.${signature}`;
}

/** 校验点击令牌：签名不符/负载不合法 → null（跳转拒绝，防伪造刷量与开放重定向） */
export async function verifyAdClickToken(
  token: string,
  secret: string,
): Promise<AdClickPayload | null> {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!payload || !/^[0-9a-f]{64}$/.test(signature)) return null;
  const expected = await hmacSha256Hex(secret, payload);
  if (expected !== signature) return null;
  return decodeAdClickPayload(payload);
}

/** 属性值实体还原（与 rich-html.ts unescapeAttr 同规则） */
function unescapeAttr(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** 属性值转义（href 序列化用） */
function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * 把 Telegram HTML 中的 http(s) 链接改写为点击追踪跳转地址（两阶段实现：
 * 先收集全部待追踪链接并异步生成签名令牌，再一次性替换 —— 同步 replace
 * 回调内无法 await）。无可用公网基址时原样返回（链接直发，不产生点击统计）。
 */
export async function trackAdHtmlLinks(html: string, campaignId: string): Promise<string> {
  const baseUrl = await resolveAdClickBaseUrl();
  if (!baseUrl) return html;
  const secret = await getOrCreateAdClickSecret();
  const clickPrefix = `${baseUrl}/api/ads/click?t=`;
  const hrefs: string[] = [];
  html.replace(/<a href="([^"]*)">/g, (match, hrefRaw: string) => {
    const href = unescapeAttr(hrefRaw);
    if (/^https?:\/\//i.test(href) && !href.startsWith(clickPrefix)) hrefs.push(href);
    return match;
  });
  if (hrefs.length === 0) return html;
  const tokenByHref = new Map<string, string>();
  for (const href of new Set(hrefs)) {
    tokenByHref.set(href, await buildAdClickToken(campaignId, href, secret));
  }
  return html.replace(/<a href="([^"]*)">/g, (match, hrefRaw: string) => {
    const href = unescapeAttr(hrefRaw);
    const token = tokenByHref.get(href);
    if (!token) return match;
    return `<a href="${escapeAttr(`${clickPrefix}${token}`)}">`;
  });
}

/**
 * v4.0.4 内嵌按钮 URL 的点击追踪改写（与正文链接同一令牌机制）：
 * http(s) 链接改写为本系统跳转地址；无可用公网基址或非 http(s)（tg:// 等）
 * 时原样返回（按钮照常携带，点击不产生统计）。
 */
export async function trackAdButtonUrl(url: string, campaignId: string): Promise<string> {
  const baseUrl = await resolveAdClickBaseUrl();
  if (!baseUrl) return url;
  if (!/^https?:\/\//i.test(url)) return url;
  const secret = await getOrCreateAdClickSecret();
  const token = await buildAdClickToken(campaignId, url, secret);
  return `${baseUrl}/api/ads/click?t=${token}`;
}
