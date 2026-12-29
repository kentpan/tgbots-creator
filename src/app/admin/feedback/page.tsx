import Link from "next/link";
import {
  FEEDBACK_TICKET_STATUS,
  listFeedbackReplies,
  listFeedbackTickets,
  getFeedbackTicket,
  type FeedbackTicketRow,
} from "@/database/feedback-operations";
import { listBots } from "@/database/operations";
import { formatBeijingDateTime } from "@/utils/datetime";
import { requirePermission } from "@/lib/auth";
import {
  closeFeedbackTicketAction,
  deleteFeedbackTicketAction,
  reopenFeedbackTicketAction,
  replyFeedbackTicketAction,
} from "./actions";
import { SubmitButton } from "@/components/admin/submit-button";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";

export const dynamic = "force-dynamic";

const STATUS_BADGES: Record<string, string> = {
  open: "bg-yellow-50 text-yellow-700 border-yellow-200",
  replied: "bg-green-50 text-green-700 border-green-200",
  closed: "bg-gray-100 text-gray-600 border-gray-200",
};

const STATUS_LABELS: Record<string, string> = {
  open: "待回复",
  replied: "已回复",
  closed: "已关闭",
};

const CONTENT_LABELS: Record<string, string> = {
  text: "文字",
  photo: "图片",
  video: "视频",
  video_note: "视频消息",
  animation: "动图",
  audio: "音频",
  voice: "语音",
  document: "文件",
  sticker: "贴纸",
};

const NOTICES: Record<string, string> = {
  replied: "回复已送达用户私聊",
  closed: "工单已关闭",
  reopened: "工单已标记为待回复",
  deleted: "工单及其往来记录已删除",
};

const ERRORS: Record<string, string> = {
  "missing-id": "工单不存在或已被删除",
  "empty-reply": "回复内容不能为空",
  "deliver-failed": "回复已记录，但发送到用户私聊失败",
};

function snippet(text: string | null, maxLength = 48): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength)}…` : flat;
}

function ticketSummary(ticket: FeedbackTicketRow): string {
  if (ticket.contentType === "text") return snippet(ticket.text) || "（空）";
  return `${CONTENT_LABELS[ticket.contentType] ?? ticket.contentType}${ticket.text ? ` · ${snippet(ticket.text, 24)}` : ""}`;
}

/** 工单/往来的媒体内容（经服务端媒体路由读取 Telegram 文件；读取失败在控制台输出，页面显示类型标注） */
function MediaContent({ mediaUrl, contentType, label }: { mediaUrl: string; contentType: string; label: string }) {
  if (contentType === "photo" || contentType === "animation" || contentType === "sticker") {
    return <img src={mediaUrl} alt={label} className="mt-2 max-h-64 max-w-full rounded-md border object-contain" />;
  }
  if (contentType === "video" || contentType === "video_note") {
    return <video src={mediaUrl} controls className="mt-2 max-h-64 max-w-full rounded-md border" />;
  }
  if (contentType === "voice" || contentType === "audio") {
    return <audio src={mediaUrl} controls className="mt-2 w-full" />;
  }
  return (
    <a href={mediaUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm text-primary hover:underline">
      📎 {label}（点击下载）
    </a>
  );
}

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{
    bot?: string;
    status?: string;
    q?: string;
    page?: string;
    id?: string;
    saved?: string;
    error?: string;
    message?: string;
  }>;
}) {
  await requirePermission("feedback:view");
  const params = await searchParams;
  const pageSize = 20;
  const page = Math.max(1, Number(params.page ?? "1") || 1);
  const botId = params.bot && /^\d+$/.test(params.bot) ? BigInt(params.bot) : undefined;
  const status =
    params.status && Object.values(FEEDBACK_TICKET_STATUS).includes(params.status as never)
      ? (params.status as (typeof FEEDBACK_TICKET_STATUS)[keyof typeof FEEDBACK_TICKET_STATUS])
      : undefined;
  const keyword = params.q?.trim() || undefined;
  const [bots, { rows, total }] = await Promise.all([
    listBots(),
    listFeedbackTickets({ botId, status, keyword, page, pageSize }),
  ]);
  const botNameById = new Map(bots.map((bot) => [String(bot.id), bot.name]));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedId = params.id && /^\d+$/.test(params.id) ? BigInt(params.id) : null;
  const selected = selectedId ? await getFeedbackTicket(selectedId) : null;
  const replies = selected ? await listFeedbackReplies(selected.id) : [];

  const buildUrl = (overrides: Record<string, string | undefined>): string => {
    const search = new URLSearchParams();
    const merged: Record<string, string | undefined> = {
      bot: botId ? String(botId) : undefined,
      status,
      q: keyword,
      ...overrides,
    };
    for (const [key, value] of Object.entries(merged)) {
      if (value) search.set(key, value);
    }
    const query = search.toString();
    return query ? `/admin/feedback?${query}` : "/admin/feedback";
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">用户反馈</h1>
        <p className="text-sm text-muted-foreground">
          各机器人「客服支持 / 用户反馈」交互在私聊中提交的工单（用户发送一条消息 = 一张工单），记录接收机器人、用户名与手机号（能获取到时）。在这里回复用户，回复内容由机器人直接发送到用户私聊。时间为北京时间。
          共 {total} 条工单。
        </p>
      </div>

      {params.saved && NOTICES[params.saved] ? (
        <div className="rounded-md border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
          {NOTICES[params.saved]}
        </div>
      ) : null}
      {params.error && ERRORS[params.error] ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {ERRORS[params.error]}
          {params.message ? `：${params.message}` : ""}
        </div>
      ) : null}

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        <div className="space-y-1">
          <label htmlFor="bot" className="block text-sm font-medium">机器人</label>
          <select id="bot" name="bot" defaultValue={botId ? String(botId) : ""} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
            <option value="">全部机器人</option>
            {bots.map((bot) => (
              <option key={String(bot.id)} value={String(bot.id)}>
                {bot.name}
                {bot.username ? ` (@${bot.username})` : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="status" className="block text-sm font-medium">状态</label>
          <select id="status" name="status" defaultValue={status ?? ""} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
            <option value="">全部状态</option>
            <option value="open">待回复</option>
            <option value="replied">已回复</option>
            <option value="closed">已关闭</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="q" className="block text-sm font-medium">关键词</label>
          <input
            id="q"
            name="q"
            defaultValue={keyword ?? ""}
            placeholder="工单内容 / 用户名 / 用户 ID"
            className="h-10 w-56 rounded-md border border-input bg-background px-3 text-sm"
          />
        </div>
        <button type="submit" className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          筛选
        </button>
      </form>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="rounded-xl border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b text-left text-sm text-muted-foreground">
                  <th className="px-4 py-3 font-medium">ID</th>
                  <th className="px-4 py-3 font-medium">机器人</th>
                  <th className="px-4 py-3 font-medium">用户</th>
                  <th className="px-4 py-3 font-medium">手机号</th>
                  <th className="px-4 py-3 font-medium">内容</th>
                  <th className="px-4 py-3 font-medium">状态</th>
                  <th className="px-4 py-3 font-medium">往来</th>
                  <th className="px-4 py-3 font-medium">提交时间</th>
                  <th className="px-4 py-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      没有符合条件的工单
                    </td>
                  </tr>
                ) : (
                  rows.map((ticket) => {
                    const active = selected && selected.id === ticket.id;
                    return (
                      <tr key={String(ticket.id)} className={`border-b last:border-0 ${active ? "bg-primary/5" : ""}`}>
                        <td className="px-4 py-3 text-sm font-mono">#{String(ticket.id)}</td>
                        <td className="px-4 py-3 text-sm">{ticket.botName ?? botNameById.get(String(ticket.botId)) ?? `机器人 #${String(ticket.botId)}`}</td>
                        <td className="px-4 py-3 text-sm">
                          <div>{ticket.username ? `@${ticket.username}` : ticket.firstName || "匿名用户"}</div>
                          <div className="font-mono text-xs text-muted-foreground">{String(ticket.userId)}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs">{ticket.phone ?? "—"}</td>
                        <td className="max-w-72 px-4 py-3 text-sm">
                          <span className="truncate">{ticketSummary(ticket)}</span>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${STATUS_BADGES[ticket.status] ?? "border-gray-200 text-gray-600"}`}>
                            {STATUS_LABELS[ticket.status] ?? ticket.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">{ticket.replyCount}</td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">{formatBeijingDateTime(ticket.createdTime)}</td>
                        <td className="px-4 py-3">
                          <Link
                            href={buildUrl({ id: String(ticket.id), page: String(page) })}
                            className="inline-flex h-8 items-center rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10"
                          >
                            查看
                          </Link>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t px-4 py-3">
            <span className="text-sm text-muted-foreground">第 {page} / {totalPages} 页</span>
            <div className="flex items-center gap-2">
              {page > 1 ? (
                <Link href={buildUrl({ page: String(page - 1) })} className="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-accent">
                  上一页
                </Link>
              ) : null}
              {page < totalPages ? (
                <Link href={buildUrl({ page: String(page + 1) })} className="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-accent">
                  下一页
                </Link>
              ) : null}
            </div>
          </div>
        </div>

        {/* 工单详情：原始内容 + 往来记录 + 回复表单 */}
        <div className="space-y-4">
          {selected ? (
            <>
              <div className="rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">工单 #{String(selected.id)}</p>
                    <p className="text-xs text-muted-foreground">
                      {selected.botName ?? botNameById.get(String(selected.botId)) ?? `机器人 #${String(selected.botId)}`} ·{" "}
                      {selected.username ? `@${selected.username}` : selected.firstName || "匿名用户"}（{String(selected.userId)}）
                      {selected.phone ? ` · 📱 ${selected.phone}` : ""} · 提交于 {formatBeijingDateTime(selected.createdTime)}（北京时间）
                    </p>
                  </div>
                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${STATUS_BADGES[selected.status] ?? "border-gray-200 text-gray-600"}`}>
                    {STATUS_LABELS[selected.status] ?? selected.status}
                  </span>
                </div>
                <div className="mt-3 rounded-md border bg-muted/20 p-3 text-sm">
                  {selected.contentType === "text" ? (
                    <p className="whitespace-pre-wrap break-words">{selected.text}</p>
                  ) : (
                    <>
                      <p className="text-muted-foreground">
                        {CONTENT_LABELS[selected.contentType] ?? selected.contentType}
                        {selected.text ? `：${selected.text}` : ""}
                      </p>
                      {selected.fileId ? (
                        <MediaContent
                          mediaUrl={`/api/admin/feedback/media?t=${String(selected.id)}`}
                          contentType={selected.contentType}
                          label={CONTENT_LABELS[selected.contentType] ?? selected.contentType}
                        />
                      ) : null}
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {replies.length === 0 ? (
                  <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">暂无往来记录</p>
                ) : (
                  replies.map((reply) => (
                    <div key={String(reply.id)} className={`rounded-lg border p-3 text-sm ${reply.fromAdmin ? "border-primary/30 bg-primary/5" : "bg-card"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {reply.fromAdmin
                            ? `💬 客服 ${reply.adminUsername ?? `#${String(reply.adminId ?? "")}`}`
                            : "🧑 用户补充"}
                        </span>
                        <span>{formatBeijingDateTime(reply.createdTime)}</span>
                      </div>
                      {reply.contentType === "text" ? (
                        <p className="mt-1 whitespace-pre-wrap break-words">{reply.text}</p>
                      ) : (
                        <MediaContent
                          mediaUrl={`/api/admin/feedback/media?t=${String(selected.id)}&r=${String(reply.id)}`}
                          contentType={reply.contentType}
                          label={CONTENT_LABELS[reply.contentType] ?? reply.contentType}
                        />
                      )}
                      {reply.fromAdmin ? (
                        <p className={`mt-1 text-xs ${reply.deliveryError ? "text-red-600" : "text-muted-foreground"}`}>
                          {reply.deliveryError ? `⚠️ 送达失败：${reply.deliveryError}` : `已送达用户私聊（消息 #${reply.messageId ?? "-"}）`}
                        </p>
                      ) : null}
                    </div>
                  ))
                )}
              </div>

              <form action={replyFeedbackTicketAction} className="space-y-2 rounded-xl border bg-card p-4">
                <input type="hidden" name="id" value={String(selected.id)} />
                <label htmlFor="reply" className="block text-sm font-medium">回复用户（由机器人发送到该用户的私聊）</label>
                <textarea
                  id="reply"
                  name="reply"
                  rows={4}
                  maxLength={3500}
                  required
                  placeholder="请输入回复内容…"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">回复后工单状态变为「已回复」；用户可在机器人内查看并继续补充说明。</span>
                  <SubmitButton
                    className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                    pendingLabel="发送中…"
                  >
                    发送回复
                  </SubmitButton>
                </div>
              </form>

              <div className="flex flex-wrap items-center gap-2">
                {selected.status === FEEDBACK_TICKET_STATUS.CLOSED ? (
                  <form action={reopenFeedbackTicketAction}>
                    <input type="hidden" name="id" value={String(selected.id)} />
                    <SubmitButton className="inline-flex h-9 items-center rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10" pendingLabel="处理中…">
                      标记待回复
                    </SubmitButton>
                  </form>
                ) : (
                  <form action={closeFeedbackTicketAction}>
                    <input type="hidden" name="id" value={String(selected.id)} />
                    <SubmitButton className="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-accent" pendingLabel="处理中…">
                      关闭工单
                    </SubmitButton>
                  </form>
                )}
                <ConfirmDialog
                  title={`删除工单 #${String(selected.id)}？`}
                  description="将删除该工单及其全部往来记录，删除后不可恢复（不影响用户私聊中已收到的消息）。"
                  confirmLabel="确认删除"
                  action={deleteFeedbackTicketAction}
                  fields={{ id: String(selected.id) }}
                  trigger="删除工单"
                  triggerClassName="inline-flex h-9 items-center rounded-md border border-red-200 px-3 text-sm font-medium text-red-600 hover:bg-red-50"
                />
                <Link href={buildUrl({ id: undefined })} className="inline-flex h-9 items-center px-2 text-sm text-muted-foreground hover:text-foreground">
                  收起详情
                </Link>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
              点击左侧工单的「查看」查看内容与往来记录，并在此回复用户
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
