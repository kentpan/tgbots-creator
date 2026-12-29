import { NextResponse } from "next/server";
import { Bot } from "grammy";
import { hasPermission, getCurrentAdmin } from "@/lib/auth";
import { getBot } from "@/database/operations";
import { listFeedbackReplies, getFeedbackTicket } from "@/database/feedback-operations";
import { telegramApiRoot, telegramBotClientOptions, telegramProxyFetch } from "@/lib/telegram/transport";

/**
 * 用户反馈工单媒体预览（v4.0.8）：GET /api/admin/feedback/media?t=<工单 id>[&r=<往来 id>]
 *
 * 工单/往来记录只保存 Telegram file_id；管理端查看媒体时经 Bot API getFile 取临时路径，
 * 再经统一出站传输层下载文件流式返回（Bot token 只在服务端使用，不下发浏览器）。
 * 需要 feedback:view 权限。
 */
export async function GET(request: Request): Promise<NextResponse | Response> {
  const admin = await getCurrentAdmin();
  if (!admin) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  if (!hasPermission(admin, "feedback:view")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }
  const url = new URL(request.url);
  const ticketRaw = url.searchParams.get("t") ?? "";
  const replyRaw = url.searchParams.get("r") ?? "";
  if (!/^\d+$/.test(ticketRaw)) {
    return NextResponse.json({ ok: false, error: "缺少工单标识" }, { status: 400 });
  }
  const ticket = await getFeedbackTicket(BigInt(ticketRaw));
  if (!ticket) {
    return NextResponse.json({ ok: false, error: "工单不存在" }, { status: 404 });
  }
  let fileId: string | null;
  let contentType: string;
  if (replyRaw) {
    if (!/^\d+$/.test(replyRaw)) {
      return NextResponse.json({ ok: false, error: "往来标识不合法" }, { status: 400 });
    }
    const reply = (await listFeedbackReplies(ticket.id)).find((item) => String(item.id) === replyRaw);
    if (!reply) {
      return NextResponse.json({ ok: false, error: "往来记录不存在" }, { status: 404 });
    }
    fileId = reply.fileId;
    contentType = reply.contentType;
  } else {
    fileId = ticket.fileId;
    contentType = ticket.contentType;
  }
  if (!fileId) {
    return NextResponse.json({ ok: false, error: "该记录没有媒体文件" }, { status: 404 });
  }
  const bot = await getBot(ticket.botId);
  if (!bot) {
    return NextResponse.json({ ok: false, error: `机器人 #${String(ticket.botId)} 不存在` }, { status: 404 });
  }
  try {
    const api = new Bot(bot.token, telegramBotClientOptions()).api;
    const file = await api.getFile(fileId);
    if (!file.file_path) {
      return NextResponse.json({ ok: false, error: "Telegram 未返回文件路径" }, { status: 502 });
    }
    const response = await telegramProxyFetch()(
      `${telegramApiRoot()}/file/bot${bot.token}/${file.file_path}`,
      { signal: AbortSignal.timeout(20_000) },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(`[feedback] 媒体下载失败 ticket=${ticketRaw} status=${response.status}: ${detail.slice(0, 200)}`);
      return NextResponse.json({ ok: false, error: `Telegram 文件下载失败（HTTP ${response.status}）` }, { status: 502 });
    }
    return new Response(response.body, {
      status: 200,
      headers: {
        "Content-Type": contentType === "video" || contentType === "video_note" || contentType === "animation"
          ? "video/mp4"
          : contentType === "voice" || contentType === "audio"
            ? "audio/ogg"
            : contentType === "document"
              ? "application/octet-stream"
              : "image/jpeg",
        "Cache-Control": "private, max-age=300",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[feedback] 工单 ${ticketRaw} 媒体读取失败:`, error);
    return NextResponse.json({ ok: false, error: `媒体读取失败：${message}` }, { status: 502 });
  }
}
