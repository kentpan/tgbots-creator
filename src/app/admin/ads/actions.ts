"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { requirePermission, logOperation } from "@/lib/auth";
import {
  countAdCampaignsByAlliance,
  createAdAlliance,
  createAdCampaign,
  deleteAdAlliance,
  deleteAdCampaign,
  getAdAlliance,
  getAdCampaign,
  setAdCampaignEnabled,
  updateAdAlliance,
  updateAdCampaign,
} from "@/database/operations";
import { buildAdCampaignInput, buildAllianceInput } from "@/services/ad-campaigns";
import { publishAdCampaign, unpinAdCampaign } from "@/services/ad-publisher";

function adsPath(params: Record<string, string>): string {
  const query = new URLSearchParams(params).toString();
  return query ? `/admin/ads?${query}` : "/admin/ads";
}

/**
 * 保存广告配置（v4.0.3）：广告配置只含广告本身数据（标题/内容/媒体/置顶/调度/
 * 发布时段与价格/佣金联盟开关与关联）。发布账号与目标会话由
 * 「机器人管理 → 功能配置 → 广告配置」关联（支持多条广告、多机器人共用、有序），
 * 广告机器人把所选广告发布到其登记的全部群组/频道。
 */
export async function saveAdAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  const isEdit = Boolean(idRaw && /^\d+$/.test(idRaw));

  const built = buildAdCampaignInput({
    title: String(formData.get("title") ?? ""),
    contentType: String(formData.get("content_type") ?? "text"),
    contentHtml: String(formData.get("content_html") ?? ""),
    mediaJson: String(formData.get("media_json") ?? ""),
    pin: formData.get("pin") === "1",
    buttonsText: String(formData.get("buttons_text") ?? ""),
    scheduleMode: String(formData.get("schedule_mode") ?? "manual"),
    scheduledAtRaw: String(formData.get("scheduled_at") ?? ""),
    intervalMinutesRaw: String(formData.get("interval_minutes") ?? ""),
    enabled: formData.get("enabled") === "1",
    startAtRaw: String(formData.get("start_at") ?? ""),
    endAtRaw: String(formData.get("end_at") ?? ""),
    priceRaw: String(formData.get("price") ?? ""),
    allianceEnabled: formData.get("alliance_enabled") === "1",
    allianceIdRaw: String(formData.get("alliance_id") ?? ""),
  });
  if (!built.input) {
    redirect(adsPath({ error: built.error ?? "配置不合法" }));
  }

  // v4.0.3 佣金联盟存在性校验：开启开关时关联联盟必须真实存在
  let allianceName: string | null = null;
  if (built.input.allianceEnabled && built.input.allianceId !== null) {
    const alliance = await getAdAlliance(built.input.allianceId);
    if (!alliance) {
      redirect(adsPath({ error: "所选佣金联盟不存在或已被删除，请重新选择" }));
    }
    allianceName = alliance.name;
  }

  const requestHeaders = await headers();
  const summary = `类型：${built.input.contentType === "media" ? "媒体+说明文案" : "纯文字"}；` +
    `置顶：${built.input.pin ? "开" : "关"}；调度：${built.input.scheduleMode}` +
    (built.input.buttons.length > 0
      ? `；内嵌按钮 ${built.input.buttons.reduce((count, row) => count + row.length, 0)} 个`
      : "") +
    (built.input.contentType === "media" ? `；媒体 ${built.input.media.length} 件` : "") +
    (built.input.startAt || built.input.endAt
      ? `；发布时段：${built.input.startAt ? "自" : ""}${built.input.endAt ? "至" : ""}`
      : "") +
    (built.input.price !== null ? `；发布价格 ${built.input.price} 元` : "") +
    (built.input.allianceEnabled && allianceName ? `；佣金联盟：${allianceName}` : "");
  if (isEdit) {
    const id = BigInt(idRaw);
    const existing = await getAdCampaign(id);
    if (!existing) redirect(adsPath({ error: "invalid-id" }));
    await updateAdCampaign(id, built.input);
    await logOperation(admin, {
      action: "保存广告配置",
      target: built.input.title,
      detail: summary,
      headers: requestHeaders,
    });
  } else {
    await createAdCampaign(built.input);
    await logOperation(admin, {
      action: "新建广告配置",
      target: built.input.title,
      detail: summary,
      headers: requestHeaders,
    });
  }
  revalidatePath("/admin/ads");
  revalidatePath("/admin/bots");
  redirect(adsPath({ saved: "1" }));
}

export async function toggleAdAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(adsPath({ error: "invalid-id" }));
  const campaign = await getAdCampaign(BigInt(idRaw));
  if (!campaign) redirect(adsPath({ error: "invalid-id" }));
  await setAdCampaignEnabled(campaign.id, !campaign.enabled);
  await logOperation(admin, {
    action: campaign.enabled ? "停用广告" : "启用广告",
    target: campaign.title,
    detail: `广告 #${String(campaign.id)}`,
    headers: await headers(),
  });
  revalidatePath("/admin/ads");
  revalidatePath("/admin/bots");
  redirect(adsPath({ saved: "1" }));
}

export async function publishAdAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(adsPath({ error: "invalid-id" }));
  const campaign = await getAdCampaign(BigInt(idRaw));
  if (!campaign) redirect(adsPath({ error: "invalid-id" }));
  let summary: Awaited<ReturnType<typeof publishAdCampaign>>;
  try {
    summary = await publishAdCampaign(campaign, { trigger: "manual" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    redirect(adsPath({ error: "publish-failed", detail: message, id: idRaw }));
  }
  await logOperation(admin, {
    action: "手动发布广告",
    target: campaign.title,
    detail: `成功 ${summary.success}/${summary.total}，置顶 ${summary.pinned}` +
      (summary.errors.length ? `；失败：${summary.errors.join("；")}` : ""),
    headers: await headers(),
  });
  revalidatePath("/admin/ads");
  redirect(
    adsPath({
      published: "1",
      ok: String(summary.success),
      failed: String(summary.failed),
      pinned: String(summary.pinned),
    }),
  );
}

export async function unpinAdAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(adsPath({ error: "invalid-id" }));
  const campaign = await getAdCampaign(BigInt(idRaw));
  if (!campaign) redirect(adsPath({ error: "invalid-id" }));
  let summary: Awaited<ReturnType<typeof unpinAdCampaign>>;
  try {
    summary = await unpinAdCampaign(campaign.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    redirect(adsPath({ error: "unpin-failed", detail: message, id: idRaw }));
  }
  await logOperation(admin, {
    action: "取消广告置顶",
    target: campaign.title,
    detail: `成功 ${summary.success}/${summary.total}` +
      (summary.errors.length ? `；失败：${summary.errors.join("；")}` : ""),
    headers: await headers(),
  });
  revalidatePath("/admin/ads");
  redirect(
    adsPath({
      unpinned: "1",
      ok: String(summary.success),
      failed: String(summary.failed),
    }),
  );
}

export async function deleteAdAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(adsPath({ error: "invalid-id" }));
  const campaign = await getAdCampaign(BigInt(idRaw));
  if (!campaign) redirect(adsPath({ error: "invalid-id" }));
  await deleteAdCampaign(campaign.id);
  await logOperation(admin, {
    action: "删除广告配置",
    target: campaign.title,
    detail: `广告 #${String(campaign.id)} 及其发布/点击记录已删除`,
    headers: await headers(),
  });
  revalidatePath("/admin/ads");
  revalidatePath("/admin/bots");
  redirect(adsPath({ saved: "1" }));
}

// —— v4.0.3 佣金联盟（ad_alliances）CRUD：广告配置页「🤝 佣金联盟」弹窗 ——

/**
 * 保存佣金联盟（新建/编辑）：名称 + 图标 + 介绍 + 佣金（比例或固定）+ 结算说明。
 * 存在性/范围校验由 buildAllianceInput 承担；图标键由上传接口产出。
 */
export async function saveAllianceAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  const isEdit = Boolean(idRaw && /^\d+$/.test(idRaw));

  const built = buildAllianceInput({
    name: String(formData.get("name") ?? ""),
    iconKey: String(formData.get("icon_key") ?? ""),
    description: String(formData.get("description") ?? ""),
    commissionType: String(formData.get("commission_type") ?? "rate"),
    commissionValueRaw: String(formData.get("commission_value") ?? ""),
    settlementInfo: String(formData.get("settlement_info") ?? ""),
  });
  if (!built.input) {
    redirect(adsPath({ error: built.error ?? "联盟配置不合法" }));
  }

  const requestHeaders = await headers();
  const summary = `佣金：${built.input.commissionType === "fixed" ? `固定 ${built.input.commissionValue} 元` : `比例 ${built.input.commissionValue}%`}；` +
    `图标：${built.input.iconKey ? "已上传" : "无"}` +
    (built.input.settlementInfo ? `；结算说明已配置` : "");
  if (isEdit) {
    const id = BigInt(idRaw);
    const existing = await getAdAlliance(id);
    if (!existing) redirect(adsPath({ error: "所选佣金联盟不存在或已被删除" }));
    await updateAdAlliance(id, built.input);
    await logOperation(admin, {
      action: "保存佣金联盟",
      target: built.input.name,
      detail: summary,
      headers: requestHeaders,
    });
  } else {
    await createAdAlliance(built.input);
    await logOperation(admin, {
      action: "新建佣金联盟",
      target: built.input.name,
      detail: summary,
      headers: requestHeaders,
    });
  }
  revalidatePath("/admin/ads");
  revalidatePath("/admin/bots");
  redirect(adsPath({ saved: "1", alliance: "1" }));
}

/**
 * 删除佣金联盟：被广告引用（联盟开关开启且关联本联盟）时拒绝删除，
 * 提示先关闭广告的联盟开关 —— 不做静默降级，避免广告发出去才发现联盟没了。
 */
export async function deleteAllianceAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("ads:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(adsPath({ error: "invalid-id" }));
  const id = BigInt(idRaw);
  const alliance = await getAdAlliance(id);
  if (!alliance) redirect(adsPath({ error: "所选佣金联盟不存在或已被删除" }));
  const referenced = await countAdCampaignsByAlliance(id);
  if (referenced > 0) {
    redirect(
      adsPath({
        error: "alliance-in-use",
        detail: `有 ${referenced} 条广告的佣金联盟开关正引用「${alliance.name}」，请先关闭这些广告的联盟开关再删除`,
      }),
    );
  }
  await deleteAdAlliance(id);
  await logOperation(admin, {
    action: "删除佣金联盟",
    target: alliance.name,
    detail: `佣金联盟 #${idRaw} 已删除`,
    headers: await headers(),
  });
  revalidatePath("/admin/ads");
  revalidatePath("/admin/bots");
  redirect(adsPath({ saved: "1", alliance: "1" }));
}
