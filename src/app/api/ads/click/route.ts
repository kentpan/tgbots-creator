import { NextResponse } from "next/server";
import { insertAdClickLog } from "@/database/operations";
import { getOrCreateAdClickSecret, verifyAdClickToken } from "@/services/ad-clicks";

/**
 * 广告点击追踪跳转（v4.0.3，公开接口）：
 * `GET /api/ads/click?t=<签名令牌>`
 * 发布广告时正文/文案中的 http(s) 链接已改写为本地址；Telegram 用户点击后：
 * 1) HMAC 校验令牌（防伪造刷量、防开放重定向 —— 只跳签名内包含的 URL）；
 * 2) 计入 ad_click_logs（不采集任何用户 PII，仅广告 id + 目标 URL）；
 * 3) 302 到原始地址。
 * 令牌非法（缺少/篡改）→ 400 明文提示，绝不跳转。
 */
export async function GET(request: Request): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("t") ?? "";
  if (!token) {
    return new NextResponse("缺少点击令牌", { status: 400 });
  }
  const secret = await getOrCreateAdClickSecret();
  const payload = await verifyAdClickToken(token, secret);
  if (!payload || !/^https?:\/\//i.test(payload.url)) {
    return new NextResponse("点击令牌无效", { status: 400 });
  }
  try {
    await insertAdClickLog(BigInt(payload.campaignId), payload.url);
  } catch (error) {
    // 点击统计落库失败不能吞掉跳转（用户侧点击是主流程）——记录详细错误后照常跳转
    console.error(
      `[ad-click] 广告 #${payload.campaignId} 点击落库失败（仍执行跳转）：`,
      error,
    );
  }
  return new NextResponse(null, {
    status: 302,
    headers: {
      Location: payload.url,
      "Cache-Control": "no-store",
    },
  });
}
