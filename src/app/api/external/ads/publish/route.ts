import { NextResponse } from "next/server";
import { getAdCampaign, recordApiKeyCall } from "@/database/operations";
import { publishAdCampaign } from "@/services/ad-publisher";
import { extractClientIp, verifyApiKeyBearer } from "@/services/api-keys";

/**
 * 广告发布外部 API（v4.0.3，Bearer apikey 鉴权；v4.0.5 调用统计）：
 *
 *   POST /api/external/ads/publish
 *   Authorization: Bearer <apikey>
 *   { "campaignId": "12" }
 *
 * 把已配置的广告立即发布到其关联广告机器人登记的全部群组/频道
 * （与管理后台「立即发布」同一发布管道：联盟头 / 置顶 / 点击追踪 / 发布时段窗口校验）。
 * API Key 在「API Key 管理」页创建（v4.0.5 起完整 Key 随库存储，可随时查看/复制）。
 *
 * 响应契约（与 /api/verify-codes/* 一致）：{ "success": boolean, "msg": string, "data": object }
 * - 401：缺少 / 无效 / 已停用 API Key
 * - 400：请求体不是合法 JSON 或缺少 campaignId
 * - 404：广告不存在
 * - 200：发布执行完成（success=false 时 data.errors 为逐目标会话的错误明细）
 *
 * v4.0.5 调用统计：鉴权成功后的每次调用（无论成败）写入 api_key_call_logs
 * （成功/失败、HTTP 状态码、响应时长、调用方 IP、结果摘要），管理页点击行展开查看。
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await verifyApiKeyBearer(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, msg: auth.error ?? "鉴权失败", data: {} }, { status: 401 });
  }
  const keyId = auth.key!.id;
  const startedAt = Date.now();
  const ip = extractClientIp(request);
  // 调用统计记录：只补记日志，绝不影响响应契约；失败必须输出详细错误（非静默）
  const logCall = async (success: boolean, statusCode: number, detail: string): Promise<void> => {
    try {
      await recordApiKeyCall(keyId, {
        success,
        statusCode,
        latencyMs: Date.now() - startedAt,
        ip,
        detail,
      });
    } catch (error) {
      console.error(`[external-ads] 调用统计记录失败（key #${String(keyId)}）：`, error);
    }
  };

  let payload: { campaignId?: string | number };
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    await logCall(false, 400, "请求体不是合法 JSON");
    return NextResponse.json({ success: false, msg: "请求体不是合法 JSON", data: {} }, { status: 400 });
  }
  const campaignIdRaw = String(payload.campaignId ?? "").trim();
  if (!/^\d+$/.test(campaignIdRaw)) {
    const detail = "缺少广告 id：请传 campaignId";
    await logCall(false, 400, detail);
    return NextResponse.json(
      { success: false, msg: detail, data: {} },
      { status: 400 },
    );
  }

  const campaign = await getAdCampaign(BigInt(campaignIdRaw));
  if (!campaign) {
    const detail = `广告 #${campaignIdRaw} 不存在或已被删除`;
    await logCall(false, 404, detail);
    return NextResponse.json(
      { success: false, msg: detail, data: {} },
      { status: 404 },
    );
  }

  try {
    const summary = await publishAdCampaign(campaign, { trigger: "manual" });
    console.log(
      `[external-ads] API Key「${auth.key?.name ?? "-"}」发布广告 #${campaignIdRaw}「${campaign.title}」：` +
        `成功 ${summary.success}/${summary.total}，置顶 ${summary.pinned}` +
        (summary.errors.length ? `，失败 ${summary.failed}` : ""),
    );
    const ok = summary.failed === 0;
    const msg = ok
      ? `发布完成：成功 ${summary.success}/${summary.total}，置顶 ${summary.pinned}`
      : `部分目标发布失败：成功 ${summary.success}，失败 ${summary.failed}`;
    await logCall(ok, 200, msg);
    return NextResponse.json({
      success: ok,
      msg,
      data: {
        campaign_id: campaignIdRaw,
        campaign_title: campaign.title,
        total: summary.total,
        success: summary.success,
        failed: summary.failed,
        pinned: summary.pinned,
        errors: summary.errors,
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`[external-ads] 发布广告 #${campaignIdRaw} 失败：`, error);
    await logCall(false, 500, `发布失败：${detail}`);
    return NextResponse.json({
      success: false,
      msg: `发布失败：${detail}`,
      data: { campaign_id: campaignIdRaw, errors: [detail] },
    });
  }
}
