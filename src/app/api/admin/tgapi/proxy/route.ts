/**
 * GET /api/admin/tgapi/proxy — 读取 TGAPI代理配置
 * POST /api/admin/tgapi/proxy — 保存 TGAPI代理配置
 *
 * TGAPI代理: 将 my.telegram.org 申请四步调用转发至 telegram-api-toolkit py 面板(main_proxy.py)
 * 的 /api/tg/* 接口，鉴权为 Authorization: Bearer <APIKEY>（APIKEY 在面板 TG 页创建）。
 */
import { NextResponse } from "next/server";
import { getCurrentAdmin, hasPermission } from "@/lib/auth";
import { setAppSetting } from "@/database/operations";
import { getTgapiProxyConfig, validateTgapiProxyConfig } from "@/services/tgapi-proxy";

export async function GET(): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  if (!hasPermission(admin, "settings:view") && !hasPermission(admin, "tgapi:view")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }
  const config = await getTgapiProxyConfig();
  return NextResponse.json({ ok: true, data: { config } });
}

interface ProxySavePayload {
  enabled?: boolean;
  proxyUrl?: string;
  bearerKey?: string;
}

export async function POST(req: Request): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  if (!hasPermission(admin, "settings:manage") && !hasPermission(admin, "tgapi:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }
  let body: ProxySavePayload = {};
  try {
    body = (await req.json()) as ProxySavePayload;
  } catch (e) {
    return NextResponse.json({ ok: false, error: "请求体不是有效 JSON: " + (e instanceof Error ? e.message : String(e)) }, { status: 400 });
  }
  const enabled = body.enabled ? "1" : "0";
  const proxyUrl = String(body.proxyUrl ?? "").trim().replace(/\/+$/, "");
  const candidate = {
    enabled: enabled === "1",
    proxyUrl,
    bearerKey: String(body.bearerKey ?? ""),
  } as const;
  const validationError = validateTgapiProxyConfig(candidate);
  if (validationError) {
    return NextResponse.json({ ok: false, error: validationError }, { status: 400 });
  }
  await setAppSetting("tgapi_proxy_enabled", enabled);
  await setAppSetting("tgapi_proxy_url", proxyUrl);
  await setAppSetting("tgapi_proxy_bearer_key", String(body.bearerKey ?? ""));
  const config = await getTgapiProxyConfig();
  return NextResponse.json({ ok: true, data: { config }, message: "TGAPI代理配置已保存" });
}
