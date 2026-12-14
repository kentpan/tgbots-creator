/**
 * 广告定时回调通道令牌（v4.0.4）：
 * Cloudflare Pages/Workers（workerd）无常驻进程，30 秒 setInterval 调度器只在
 * Node 运行时启动（instrumentation.ts）。Edge 形态的定时发布由两路驱动，
 * 两者最终都调用 POST /api/cron/ads 执行同一条到期扫描管道（runDueAdCampaigns）：
 *   1) pages-adapter/worker.ts 请求伴跑：每个请求经 app_settings.ads.edge_tick_at
 *      原子认领 30 秒窗口 → 自调用回调接口（携带本令牌）；
 *   2) workers 部署类型 scheduled（Cron Triggers）或任意外部定时器直接调用回调接口
 *      （Bearer API Key 或本令牌鉴权）。
 * 内部令牌存 app_settings.ads_cron_token（回调接口首次被调用时自动生成，
 * 仅供 worker 自调用；外部定时器请用「API Key 管理」创建的 Key 走 Bearer 鉴权）。
 */
import { generateVerificationToken } from "@/utils/crypto";
import { getAppSetting, setAppSetting } from "@/database/operations";

export const AD_CRON_TOKEN_SETTING_KEY = "ads_cron_token";

/** 读取（或首次自动生成）定时回调内部令牌；生成失败抛错，不静默降级。 */
export async function getOrCreateAdCronToken(): Promise<string> {
  const existing = (await getAppSetting(AD_CRON_TOKEN_SETTING_KEY) ?? "").trim();
  if (existing) return existing;
  const token = generateVerificationToken(48);
  await setAppSetting(AD_CRON_TOKEN_SETTING_KEY, token);
  return token;
}
