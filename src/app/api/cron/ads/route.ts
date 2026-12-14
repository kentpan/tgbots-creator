import { NextResponse } from "next/server";
import { getAppSetting } from "@/database/operations";
import { getOrCreateAdCronToken, AD_CRON_TOKEN_SETTING_KEY } from "@/services/ad-cron";
import { verifyApiKeyBearer } from "@/services/api-keys";
import { runDueAdCampaigns } from "@/services/ad-publisher";

/**
 * 广告定时回调接口（v4.0.4，Cloudflare Pages/Workers 定时发布驱动入口）：
 *
 *   POST /api/cron/ads
 *   鉴权（二选一）：header x-ads-cron-token / query token = 内部令牌（worker 自调用）；
 *                  或 Authorization: Bearer <apikey>（外部定时器，API Key 管理页创建）。
 *
 * Cloudflare Pages 无 Cron Triggers、workerd 无常驻进程，Node 的 30 秒调度器在
 * Edge 不启动 —— 定时/重复发布在 Edge 依赖本接口被周期性调用：
 *   - pages-adapter/worker.ts 每个请求原子认领 30 秒窗口后自调用本接口（零配置）；
 *   - workers 部署类型由 Cron Triggers（scheduled）调用；
 *   - 也可配置任意外部定时器（cron-job.org 等）携带 Bearer API Key 调用。
 * 首次调用自动生成内部令牌并返回提示（本次不执行）；到期扫描与管理后台/调度器
 * 同一条管道，只发布 next_run_at 已到期且在发布时段窗口内的广告，天然幂等。
 */
export async function POST(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const token = String(request.headers.get("x-ads-cron-token") || url.searchParams.get("token") || "");
  const stored = (await getAppSetting(AD_CRON_TOKEN_SETTING_KEY) ?? "").trim();
  if (!stored) {
    await getOrCreateAdCronToken();
    console.log("[ad-cron] 定时回调通道首次调用：已自动生成内部令牌（下次调用起生效）");
    return NextResponse.json(
      {
        ok: false,
        error: "定时回调通道已初始化（自动生成内部令牌）：请携带令牌或 Bearer API Key 重新调用",
      },
      { status: 200 },
    );
  }

  let authorized = token !== "" && token === stored;
  if (!authorized) {
    const bearer = await verifyApiKeyBearer(request);
    authorized = bearer.ok;
  }
  if (!authorized) {
    return NextResponse.json(
      { ok: false, error: "鉴权失败：缺少或无效的回调令牌 / API Key" },
      { status: 200 },
    );
  }

  const published = await runDueAdCampaigns();
  console.log(`[ad-cron] 定时回调扫描完成：${published} 条到期广告已发布`);
  return NextResponse.json({ ok: true, data: { published } });
}
