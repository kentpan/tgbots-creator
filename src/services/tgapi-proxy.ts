/**
 * TGAPI代理 —— 将 my.telegram.org 申请四步调用转发至 telegram-api-toolkit py 面板(main_proxy.py)。
 *
 * 面板端点(/api/tg/*，与面板共用端口，鉴权 Authorization: Bearer <APIKEY>，APIKEY 在面板 TG 页创建):
 *   POST /api/tg/send-code   {phone}                                            → {ok, random_hash, cookies}
 *   POST /api/tg/verify-code {phone, random_hash, code, cookies}                → {ok, stel_token, cookies}
 *   POST /api/tg/get-app     {stel_token, cookies}                              → {ok, app_exists, api_id, api_hash, form_hash}
 *   POST /api/tg/create-app  {phone, stel_token, cookies, app_title, ...}       → {ok, phone, api_id, api_hash}
 *
 * cookies 字段对调用方不透明: 面板端管理 my.telegram.org 会话(stel_ss / stel_token),
 * 调用方只需把上一步返回的 cookies 原样回传下一步。
 */

import { getAppSetting } from "@/database/operations";
import { logApi } from "@/lib/api-log";
import { normalizeTgLoginCodeForUse } from "@/services/tgapi-flow-text";

export interface TgapiProxyConfig {
  enabled: boolean;
  proxyUrl: string;
  bearerKey: string;
}

const EMPTY_CONFIG: TgapiProxyConfig = {
  enabled: false,
  proxyUrl: "",
  bearerKey: "",
};

/** 从 app_settings 读取 TGAPI代理配置 */
export async function getTgapiProxyConfig(): Promise<TgapiProxyConfig> {
  const [enabled, url, bearerKey] = await Promise.all([
    getAppSetting("tgapi_proxy_enabled"),
    getAppSetting("tgapi_proxy_url"),
    getAppSetting("tgapi_proxy_bearer_key"),
  ]);
  return {
    enabled: enabled === "1" || enabled === "true",
    proxyUrl: (url ?? "").trim().replace(/\/+$/, ""),
    bearerKey: bearerKey ?? "",
  };
}

export async function isTgapiProxyEnabled(): Promise<boolean> {
  const cfg = await getTgapiProxyConfig();
  // 只反映管理员开关状态。启用但配置不完整时必须报错，不能悄悄回退直连。
  return cfg.enabled;
}

/** 保存配置与发起请求前共用的校验。 */
export function validateTgapiProxyConfig(cfg: TgapiProxyConfig): string | null {
  if (!cfg.enabled) return null;
  if (!cfg.proxyUrl) return "已启用 TGAPI 代理，但代理地址为空";
  try {
    const parsed = new URL(cfg.proxyUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return "代理地址必须使用 http:// 或 https://";
    }
    if (!parsed.hostname) {
      return "代理地址缺少主机名";
    }
    if (parsed.username || parsed.password) {
      return "代理鉴权信息请填写在鉴权字段中，不要嵌入代理 URL";
    }
    if (parsed.pathname && parsed.pathname !== "/") {
      return "代理地址请填写根地址，不要包含路径";
    }
    if (parsed.search || parsed.hash) {
      return "代理根地址不能包含查询参数或 URL fragment";
    }
  } catch {
    return "代理地址格式无效，请填写完整 URL（含 http:// 或 https://）";
  }
  if (!cfg.bearerKey.trim()) {
    return "代理鉴权方式为 Bearer，但 APIKEY 为空";
  }
  return null;
}

/** 构造鉴权头 */
function authHeaders(cfg: TgapiProxyConfig): Record<string, string> {
  return { Authorization: `Bearer ${cfg.bearerKey}` };
}

const PROXY_TIMEOUT_MS = 60000;

/** 业务响应失败：携带面板返回的完整 JSON，供上层识别 already_applied 等结构化字段 */
export class TgapiProxyResponseError extends Error {
  readonly data: Record<string, unknown>;
  readonly status: number;
  constructor(message: string, data: Record<string, unknown>, status: number) {
    super(message);
    this.name = "TgapiProxyResponseError";
    this.data = data;
    this.status = status;
  }
}

/**
 * 网络层失败翻译：DNS 解析失败 / 证书无效 / 超时 / 拒绝连接 等 fetch 底层错误,
 * 转成管理员可自行排查的明确提示（业务响应错误不进此函数）。
 */
function translateProxyNetworkError(message: string): string {
  if (/TGAPI代理/.test(message)) return message;
  const m = message.toLowerCase();
  if (/enotfound|getaddrinfo|nodename nor servname|name or service not known|name resolved|dns/.test(m)) {
    return "代理域名无法解析（DNS 失败）：请检查网关域名 DNS 记录是否已生效";
  }
  if (/self[- ]signed|certificate|ssl|tls/.test(m)) {
    return "代理 HTTPS 证书无效（自签名/过期/域名不匹配）：请为网关域名配置有效证书";
  }
  if (/econnrefused/.test(m)) {
    return "代理端口拒绝连接：网关进程未运行，或反代端口配置错误";
  }
  if (/etimedout|timeout|abort|timed? ?out/.test(m)) {
    return "代理连接超时：网关不可达（防火墙/安全组未放行，或网关未启动）";
  }
  return `代理网络请求失败：${message}`;
}

interface ProxyCookies {
  [key: string]: string;
}

export interface TgapiAlreadyApplied {
  phone: string;
  apiId: string;
  apiHash: string;
  appliedAt: number | null;
}

export type TgapiSendCodeResult =
  | { kind: "code"; randomHash: string; cookies: ProxyCookies }
  | { kind: "already_applied"; alreadyApplied: TgapiAlreadyApplied };

/** 统一代理请求: POST JSON, 返回解析后的 JSON(失败抛 Error) */
async function proxyPost<T = Record<string, unknown>>(
  cfg: TgapiProxyConfig,
  path: string,
  body: unknown,
  startedAt: number,
): Promise<T> {
  const configError = validateTgapiProxyConfig(cfg);
  if (configError) throw new Error(`TGAPI代理配置无效：${configError}`);
  const url = `${cfg.proxyUrl}${path}`;
  const requestPayload = JSON.stringify(body);
  let statusCode: number | null = null;
  let responseText = "";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(cfg) },
      body: requestPayload,
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
    statusCode = res.status;
    responseText = await res.text();
    let data: unknown;
    try { data = JSON.parse(responseText); } catch { throw new Error(`TGAPI代理 ${path} 响应非 JSON(HTTP ${res.status}): ${responseText.slice(0, 200)}`); }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`TGAPI代理 ${path} 响应不是 JSON 对象`);
    }
    const obj = data as Record<string, unknown>;
    if (!res.ok || obj.ok !== true) {
      const errMsg = typeof obj.error === "string" && obj.error ? obj.error : `HTTP ${res.status}`;
      throw new TgapiProxyResponseError(`TGAPI代理 ${path} 失败: ${errMsg}`, obj, res.status);
    }
    logApi({ category: "tgapi", method: `proxy ${path}`, ok: true, statusCode, requestPayload, responseBody: responseText, durationMs: Date.now() - startedAt });
    return data as T;
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const causeMsg = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
    const fullMsg = causeMsg ? `${rawMsg} (${causeMsg})` : rawMsg;
    logApi({ category: "tgapi", method: `proxy ${path}`, ok: false, statusCode, requestPayload, responseBody: responseText || null, error: fullMsg, durationMs: Date.now() - startedAt });
    if (error instanceof TgapiProxyResponseError) throw error;
    throw new Error(translateProxyNetworkError(fullMsg));
  }
}

/** step 1: send-code → 登录码或已申请凭据 */
export async function proxySendCode(phone: string): Promise<TgapiSendCodeResult> {
  const cfg = await getTgapiProxyConfig();
  const configError = validateTgapiProxyConfig(cfg);
  if (configError) throw new Error(`TGAPI代理配置无效：${configError}`);
  const startedAt = Date.now();
  interface SendCodeResp {
    random_hash?: string;
    cookies?: ProxyCookies;
    already_applied?: boolean;
    phone?: string;
    api_id?: string | number;
    api_hash?: string;
    applied_at?: number | null;
    error?: string;
  }
  let data: SendCodeResp;
  try {
    data = await proxyPost<SendCodeResp>(cfg, "/api/tg/send-code", { phone }, startedAt);
  } catch (error) {
    if (error instanceof TgapiProxyResponseError && error.data.already_applied === true) {
      return {
        kind: "already_applied",
        alreadyApplied: {
          phone: String(error.data.phone ?? phone),
          apiId: String(error.data.api_id ?? ""),
          apiHash: String(error.data.api_hash ?? ""),
          appliedAt: typeof error.data.applied_at === "number" ? error.data.applied_at : null,
        },
      };
    }
    throw error;
  }
  if (typeof data.random_hash !== "string" || !data.random_hash.trim()) {
    throw new Error(`TGAPI代理 send-code 未返回 random_hash: ${data.error ?? ""}`);
  }
  return { kind: "code", randomHash: data.random_hash, cookies: data.cookies ?? {} };
}

/** step 2: verify-code → {ok, stelToken, cookies} */
export async function proxyVerifyCode(phone: string, randomHash: string, code: string, cookies: ProxyCookies): Promise<{ ok: boolean; stelToken: string; cookies: ProxyCookies; error: string }> {
  const cfg = await getTgapiProxyConfig();
  const configError = validateTgapiProxyConfig(cfg);
  if (configError) throw new Error(`TGAPI代理配置无效：${configError}`);
  const startedAt = Date.now();
  const normalizedCode = normalizeTgLoginCodeForUse(code);
  if (!normalizedCode) return { ok: false, stelToken: "", cookies, error: "登录码格式无效" };
  interface VerifyResp { ok?: boolean; stel_token?: string; cookies?: ProxyCookies; error?: string }
  let data: VerifyResp;
  try {
    data = await proxyPost<VerifyResp>(cfg, "/api/tg/verify-code", { phone, random_hash: randomHash, code: normalizedCode, cookies }, startedAt);
  } catch (error) {
    if (error instanceof TgapiProxyResponseError) {
      return {
        ok: false,
        stelToken: "",
        cookies: (error.data.cookies as ProxyCookies | undefined) ?? cookies,
        error: typeof error.data.error === "string" ? error.data.error : error.message,
      };
    }
    throw error;
  }
  if (data.ok === false) return { ok: false, stelToken: "", cookies: data.cookies ?? cookies, error: data.error ?? "登录失败" };
  if (typeof data.stel_token !== "string" || !data.stel_token.trim()) {
    return { ok: false, stelToken: "", cookies: data.cookies ?? cookies, error: data.error ?? "代理未返回 stel_token" };
  }
  return { ok: true, stelToken: data.stel_token, cookies: data.cookies ?? cookies, error: "" };
}

/** step 3: get-app → {appExists, appId, apiHash, appHash, cookies} */
export async function proxyGetApp(stelToken: string, cookies: ProxyCookies): Promise<{
  appExists: boolean; appId: string; apiHash: string; appHash: string; cookies: ProxyCookies;
}> {
  const cfg = await getTgapiProxyConfig();
  const configError = validateTgapiProxyConfig(cfg);
  if (configError) throw new Error(`TGAPI代理配置无效：${configError}`);
  const startedAt = Date.now();
  interface GetAppResp { app_exists?: boolean; api_id?: string | number; api_hash?: string; form_hash?: string; cookies?: ProxyCookies; error?: string }
  const data = await proxyPost<GetAppResp>(cfg, "/api/tg/get-app", { stel_token: stelToken, cookies }, startedAt);
  return {
    appExists: !!data.app_exists,
    appId: String(data.api_id ?? ""),
    apiHash: String(data.api_hash ?? ""),
    appHash: String(data.form_hash ?? ""),
    cookies: data.cookies ?? cookies,
  };
}

/** step 4: create-app → {appId, apiHash, cookies} */
export async function proxyCreateApp(input: {
  phone: string; stelToken: string; cookies: ProxyCookies; formHash: string; appTitle: string; appShortName: string;
  appPlatform: string; appUrl: string; appDescription: string;
}): Promise<{ appId: string; apiHash: string; cookies: ProxyCookies }> {
  const cfg = await getTgapiProxyConfig();
  const configError = validateTgapiProxyConfig(cfg);
  if (configError) throw new Error(`TGAPI代理配置无效：${configError}`);
  const startedAt = Date.now();
  interface CreateResp { api_id?: string | number; api_hash?: string; cookies?: ProxyCookies; error?: string }
  const data = await proxyPost<CreateResp>(cfg, "/api/tg/create-app", {
    phone: input.phone,
    stel_token: input.stelToken, cookies: input.cookies, form_hash: input.formHash,
    app_title: input.appTitle, app_shortname: input.appShortName,
    app_platform: input.appPlatform, app_url: input.appUrl, app_desc: input.appDescription,
  }, startedAt);
  if (!data.api_id || !data.api_hash) throw new Error(`TGAPI代理 create-app 未返回凭据: ${data.error ?? ""}`);
  return { appId: String(data.api_id), apiHash: String(data.api_hash), cookies: data.cookies ?? input.cookies };
}
