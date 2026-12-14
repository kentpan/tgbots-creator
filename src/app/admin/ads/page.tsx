import {
  getAdClickStatsMap,
  getAdPublishStatsMap,
  listAdAlliances,
  listAdCampaigns,
  listAdPublishLogs,
  type AdCampaignRow,
} from "@/database/operations";
import { requirePermission } from "@/lib/auth";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";
import { richHtmlToPlainText } from "@/services/rich-html";
import { adMediaUrl, allianceCommissionLabel } from "@/services/ad-campaigns";
import { SubmitButton } from "@/components/admin/submit-button";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { AdCampaignDialog, type AdCampaignDialogData } from "./ad-campaign-dialog";
import { AllianceManagerDialog, type AdAllianceItem } from "./alliance-dialog";
import { AdLogsDialog, type AdLogItem } from "./ad-logs-dialog";
import {
  deleteAdAction,
  publishAdAction,
  toggleAdAction,
  unpinAdAction,
} from "./actions";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "invalid-id": "广告不存在或已被删除",
  "publish-failed": "发布失败",
  "unpin-failed": "取消置顶失败",
  "alliance-in-use": "佣金联盟正被广告引用，无法删除",
};

function scheduleLabel(campaign: AdCampaignRow): string {
  if (campaign.scheduleMode === "manual") return "手动";
  if (campaign.scheduleMode === "once") return "定时单次";
  return `每 ${campaign.intervalMinutes ?? "-"} 分钟`;
}

/** 发布时段 + 价格展示行（发布时间单元格内） */
function windowLines(campaign: AdCampaignRow): string[] {
  const lines: string[] = [];
  if (campaign.startAt || campaign.endAt) {
    lines.push(
      `时段：${campaign.startAt ? formatBeijingDateTimeMinute(campaign.startAt) : "不限"} ~ ${
        campaign.endAt ? formatBeijingDateTimeMinute(campaign.endAt) : "不限"
      }`,
    );
  }
  if (campaign.price !== null) {
    lines.push(`价格：¥${campaign.price}`);
  }
  return lines;
}

function statusBadge(campaign: AdCampaignRow): React.ReactNode {
  if (!campaign.enabled) {
    return (
      <span className="inline-flex rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs text-gray-500">
        已停用
      </span>
    );
  }
  if (campaign.lastError) {
    return (
      <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-700">
        上次有失败
      </span>
    );
  }
  return (
    <span className="inline-flex rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-xs text-green-700">
      启用中
    </span>
  );
}

function toDialogData(campaign: AdCampaignRow): AdCampaignDialogData {
  return {
    id: String(campaign.id),
    title: campaign.title,
    contentType: campaign.contentType,
    contentHtml: campaign.contentHtml,
    media: campaign.media,
    pin: campaign.pin,
    buttons: campaign.buttons,
    scheduleMode: campaign.scheduleMode,
    scheduledAtText: campaign.scheduledAt ? formatBeijingDateTimeMinute(campaign.scheduledAt) : "",
    intervalMinutes: campaign.intervalMinutes,
    enabled: campaign.enabled,
    startAtText: campaign.startAt ? formatBeijingDateTimeMinute(campaign.startAt) : "",
    endAtText: campaign.endAt ? formatBeijingDateTimeMinute(campaign.endAt) : "",
    price: campaign.price,
    allianceEnabled: campaign.allianceEnabled,
    allianceId: campaign.allianceId === null ? null : String(campaign.allianceId),
  };
}

export default async function AdsPage({
  searchParams,
}: {
  searchParams: Promise<{
    saved?: string;
    alliance?: string;
    error?: string;
    detail?: string;
    id?: string;
    published?: string;
    unpinned?: string;
    ok?: string;
    failed?: string;
    pinned?: string;
  }>;
}) {
  await requirePermission("ads:view");
  const params = await searchParams;
  const [campaigns, recentLogs, alliances, publishStats, clickStats] = await Promise.all([
    listAdCampaigns(),
    listAdPublishLogs(undefined, 200),
    listAdAlliances(),
    getAdPublishStatsMap(),
    getAdClickStatsMap(),
  ]);
  const allianceById = new Map(alliances.map((alliance) => [String(alliance.id), alliance]));

  const allianceItems: AdAllianceItem[] = alliances.map((alliance) => ({
    id: String(alliance.id),
    name: alliance.name,
    iconKey: alliance.iconKey,
    description: alliance.description,
    commissionType: alliance.commissionType,
    commissionValue: alliance.commissionValue,
    settlementInfo: alliance.settlementInfo,
  }));

  const logsByCampaign = new Map<string, AdLogItem[]>();
  const pinnedCampaignIds = new Set<string>();
  for (const log of recentLogs) {
    const key = String(log.campaignId);
    if (log.pinned && !log.unpinnedAt) pinnedCampaignIds.add(key);
    const list = logsByCampaign.get(key) ?? [];
    if (list.length < 10) {
      list.push({
        id: String(log.id),
        chatId: log.chatId,
        chatTitle: log.chatTitle,
        messageId: log.messageId,
        pinned: log.pinned,
        unpinnedAt: log.unpinnedAt ? log.unpinnedAt.toISOString() : null,
        status: log.status,
        errorText: log.errorText,
        publishedAt: log.publishedAt.toISOString(),
      });
      logsByCampaign.set(key, list);
    }
  }

  const notice = params.saved
    ? params.alliance
      ? "佣金联盟配置已保存"
      : "广告配置已保存"
    : params.published
      ? `发布完成：成功 ${params.ok ?? "0"}，失败 ${params.failed ?? "0"}，置顶 ${params.pinned ?? "0"}`
      : params.unpinned
        ? `取消置顶完成：成功 ${params.ok ?? "0"}，失败 ${params.failed ?? "0"}`
        : null;
  const noticeHasFailure =
    (params.published || params.unpinned) && Number(params.failed ?? "0") > 0;
  const errorText = params.error
    ? `${ERRORS[params.error] ?? "操作失败"}${params.detail ? `：${params.detail}` : ""}`
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">广告配置</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            管理广告本身的数据（名称、内容、置顶、发布时段与价格、佣金联盟、发布时间与统计）；在「机器人管理 → 功能配置 →
            广告配置」中开启并选择广告后，由广告机器人发布到其登记的全部群组/频道。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AllianceManagerDialog
            alliances={allianceItems}
            trigger="🤝 佣金联盟"
            triggerClassName="inline-flex h-10 items-center rounded-md border border-violet-300 px-4 text-sm font-medium text-violet-700 hover:bg-violet-50"
          />
          <AdCampaignDialog
            alliances={allianceItems}
            trigger="＋ 新建配置"
            triggerClassName="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          />
        </div>
      </div>

      {notice ? (
        <div
          className={`rounded-md border px-4 py-3 text-sm ${
            noticeHasFailure
              ? "border-amber-200 bg-amber-50 text-amber-700"
              : "border-green-200 bg-green-50 text-green-700"
          }`}
        >
          {notice}
        </div>
      ) : null}
      {errorText ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorText}
        </div>
      ) : null}

      <div className="rounded-lg border bg-muted/20 p-4 text-sm">
        <div className="font-medium">发布规则（v4.0.4）</div>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li>
            广告配置不包含机器人与目标会话：发布账号在「机器人管理 → 功能配置 → 广告配置」中关联（每个广告机器人可选多条广告并排序，多个广告机器人可关联同一条广告）。
          </li>
          <li>目标会话 = 关联机器人登记的全部群组/频道（机器人管理员列表）；置顶需「置顶消息」权限。</li>
          <li>
            v4.0.4 单置顶：同一广告在同一会话始终只保留一条置顶 —— 重复发布时自动先取消旧置顶再置顶新消息；不同广告互不影响，各自独立置顶。
          </li>
          <li>
            v4.0.4 内嵌按钮（可选）：发布消息携带蓝色按钮行（如 VIEW BOT / 加入游戏）；置顶消息的首按钮会显示在群/频道顶部置顶栏；相册消息（2-9 件媒体）由 Telegram 限制不支持按钮，保存时已拦截。
          </li>
          <li>
            发布时长（开始-结束时间）内才允许发布（定时与手动同规则）；配置发布价格仅作为投放计费记录，不自动收费。
          </li>
          <li>
            佣金联盟开关开启并选择联盟后，广告以联盟广告形式发布（消息头部带「🤝 联盟名称+介绍」）；未开启 = 普通广告。
          </li>
          <li>
            统计 = 发布次数（成功/全部目标会话）、最近发布时间与点击次数；点击次数来自发布内容中的链接与按钮经本系统跳转统计
            （需在「系统设置 → api.base_url」配置公网可达地址）。
          </li>
          <li>媒体发布经 Bot API 直传 Telegram：1 件 = 单图文/单视频 + 说明；2-9 件 = 宫格相册（图片+视频可混合）。</li>
          <li>
            定时任务：Node 运行时由调度器每 30 秒扫描；Cloudflare Pages/Workers（Edge）由请求伴跑 + Cron Triggers/外部定时器驱动
            （详见 README「定时发布」）；停用广告后不再自动触发；删除广告不会撤回已发送的消息。
          </li>
          <li>外部系统可用「API Key 管理」创建的 Key 调用 POST /api/external/ads/publish 立即发布广告（Bearer 鉴权）。</li>
        </ul>
      </div>

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-3">广告</th>
              <th className="px-4 py-3">置顶</th>
              <th className="px-4 py-3">发布时间</th>
              <th className="px-4 py-3">统计</th>
              <th className="px-4 py-3">状态</th>
              <th className="px-4 py-3">操作</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  暂无广告配置。点击右上角「新建配置」创建第一条广告，再到「机器人管理 →
                  功能配置 → 广告配置」选择它。
                </td>
              </tr>
            ) : (
              campaigns.map((campaign) => {
                const logs = logsByCampaign.get(String(campaign.id)) ?? [];
                const hasPinned = pinnedCampaignIds.has(String(campaign.id));
                const summary = richHtmlToPlainText(campaign.contentHtml).slice(0, 60);
                const firstPhoto =
                  campaign.contentType === "media" && campaign.media.length > 0
                    ? campaign.media.find((item) => item.type === "photo")
                    : undefined;
                const alliance =
                  campaign.allianceEnabled && campaign.allianceId !== null
                    ? allianceById.get(String(campaign.allianceId)) ?? null
                    : null;
                const publishStat = publishStats.get(String(campaign.id));
                const clickStat = clickStats.get(String(campaign.id));
                const windowText = windowLines(campaign);
                return (
                  <tr key={String(campaign.id)} className="border-b last:border-0 align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-start gap-2">
                        {firstPhoto ? (
                          <img
                            src={adMediaUrl(firstPhoto.key)}
                            alt={campaign.title}
                            className="h-10 w-10 shrink-0 rounded-md object-cover"
                          />
                        ) : null}
                        <div>
                          <div className="font-medium">{campaign.title}</div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {campaign.contentType === "media"
                              ? `媒体+说明文案 · ${campaign.media.length} 件`
                              : "纯文字"}
                            {campaign.buttons.length > 0
                              ? ` · 按钮 ${campaign.buttons.reduce((count, row) => count + row.length, 0)} 个`
                              : ""}
                            {summary ? ` · ${summary}…` : ""}
                          </div>
                          {alliance ? (
                            <div className="mt-1 flex items-center gap-1">
                              {alliance.iconKey ? (
                                <img
                                  src={adMediaUrl(alliance.iconKey)}
                                  alt={alliance.name}
                                  className="h-4 w-4 rounded-full object-cover"
                                />
                              ) : null}
                              <span className="inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] text-violet-700">
                                🤝 {alliance.name} · {allianceCommissionLabel(alliance)}
                              </span>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {campaign.pin ? (
                        <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs text-blue-700">
                          置顶广告
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">普通消息</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      <div>{scheduleLabel(campaign)}</div>
                      {campaign.scheduleMode !== "manual" && campaign.nextRunAt ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          下次：{formatBeijingDateTimeMinute(campaign.nextRunAt)}
                        </div>
                      ) : null}
                      {windowText.map((line) => (
                        <div key={line} className="mt-1 text-xs text-muted-foreground">
                          {line}
                        </div>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div>
                        发布：
                        {publishStat ? `${publishStat.success}/${publishStat.total} 次` : "0 次"}
                      </div>
                      <div className="mt-1">点击：{clickStat?.clicks ?? 0} 次</div>
                      {publishStat?.lastPublishedAt ? (
                        <div className="mt-1 text-muted-foreground">
                          最近发布：{formatBeijingDateTimeMinute(publishStat.lastPublishedAt)}
                        </div>
                      ) : (
                        <div className="mt-1 text-muted-foreground">尚未发布</div>
                      )}
                      {campaign.lastError ? (
                        <div className="mt-1 max-w-56 text-red-600" title={campaign.lastError}>
                          最近失败：{campaign.lastError}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">{statusBadge(campaign)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <AdCampaignDialog
                          campaign={toDialogData(campaign)}
                          alliances={allianceItems}
                          trigger="编辑"
                          triggerClassName="inline-flex h-8 items-center rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10"
                        />
                        <form action={publishAdAction}>
                          <input type="hidden" name="id" value={String(campaign.id)} />
                          <SubmitButton
                            className="inline-flex h-8 items-center rounded-md border border-green-300 px-3 text-sm text-green-700 hover:bg-green-50"
                            pendingLabel="发布中…"
                            confirmMessage="立即把这条广告发布到关联广告机器人登记的全部群组/频道？"
                          >
                            立即发布
                          </SubmitButton>
                        </form>
                        {campaign.pin || hasPinned ? (
                          <form action={unpinAdAction}>
                            <input type="hidden" name="id" value={String(campaign.id)} />
                            <SubmitButton
                              className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-accent"
                              pendingLabel="处理中…"
                              confirmMessage="取消该广告全部仍置顶的消息？"
                            >
                              取消置顶
                            </SubmitButton>
                          </form>
                        ) : null}
                        <form action={toggleAdAction}>
                          <input type="hidden" name="id" value={String(campaign.id)} />
                          <SubmitButton
                            className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-accent"
                            pendingLabel="处理中…"
                          >
                            {campaign.enabled ? "停用" : "启用"}
                          </SubmitButton>
                        </form>
                        <AdLogsDialog
                          logs={logs}
                          trigger={`记录（${logs.length}）`}
                          triggerClassName="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-accent"
                        />
                        <ConfirmDialog
                          trigger="删除"
                          triggerClassName="inline-flex h-8 items-center rounded-md border border-red-200 px-3 text-sm font-medium text-red-600 hover:bg-red-50"
                          title={`删除广告配置 · ${campaign.title}`}
                          description="将删除该广告配置及其全部发布/点击记录，已发送到 Telegram 的消息不会自动撤回。此操作不可撤销，确定继续？"
                          action={deleteAdAction}
                          fields={{ id: String(campaign.id) }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
