"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { Bot } from "grammy";
import { telegramBotClientOptions } from "@/lib/telegram/transport";
import { getBot } from "@/database/operations";
import {
  appendFeedbackReply,
  deleteFeedbackTicket,
  getFeedbackTicket,
  setFeedbackTicketStatus,
  FEEDBACK_TICKET_STATUS,
  type FeedbackTicketRow,
} from "@/database/feedback-operations";
import { logOperation, requirePermission } from "@/lib/auth";
import { renderMenuTemplate } from "@/services/menu-config";
import { BOT_DEFAULT_LOCALE } from "@/services/bot-messages";
import { resolveSupportTextsForBot } from "@/bot/handlers/support";
import { parseBotProfile } from "@/bot/multi-runtime";

/**
 * 用户反馈（客服支持工单）管理动作（v4.0.8）：
 * - 回复：经机器人私聊把客服回复发送给用户（附「查看工单」按钮），送达结果随往来记录；
 * - 关闭 / 重新打开：工单状态流转；
 * - 删除：删除工单及其全部往来记录。
 */

function pagePath(params: Record<string, string>): string {
  const query = new URLSearchParams(params).toString();
  return query ? `/admin/feedback?${query}` : "/admin/feedback";
}

/**
 * 把客服回复经机器人私聊送达用户（返回送达结果；失败原因完整返回给管理端）。
 * 工单仅限私聊提交，回复一律发送到提交该工单的私聊并附「查看工单」按钮。
 */
async function deliverReply(
  ticket: FeedbackTicketRow,
  adminReply: string,
): Promise<{ ok: true; messageId: number } | { ok: false; error: string }> {
  const ticketId = ticket.id;
  const bot = await getBot(ticket.botId);
  if (!bot) return { ok: false, error: `机器人 #${String(ticket.botId)} 不存在` };
  const profile = parseBotProfile(bot.config);
  const texts = resolveSupportTextsForBot(profile, BOT_DEFAULT_LOCALE);
  const message = renderMenuTemplate(texts.replyNotice, { id: String(ticketId), text: adminReply });
  const api = new Bot(bot.token, telegramBotClientOptions()).api;
  try {
    const sent = await api.sendMessage(Number(ticket.chatId), message, {
      reply_markup: {
        inline_keyboard: [[{ text: texts.viewTicketLabel, callback_data: `spt:view:${String(ticketId)}` }]],
      },
    });
    return { ok: true, messageId: sent.message_id };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`[feedback] 客服回复发送失败 ticket=${String(ticketId)} chat=${String(ticket.chatId)}:`, error);
    return { ok: false, error: detail };
  }
}

export async function replyFeedbackTicketAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("feedback:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  const replyText = String(formData.get("reply") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(pagePath({ error: "missing-id" }));
  if (!replyText) redirect(pagePath({ id: idRaw, error: "empty-reply" }));
  const ticket = await getFeedbackTicket(BigInt(idRaw));
  if (!ticket) redirect(pagePath({ error: "missing-id" }));

  const delivery = await deliverReply(ticket, replyText);
  // 送达结果（成功 = 消息 id；失败 = 原因）随往来记录落库，管理端据实展示
  await appendFeedbackReply({
    ticketId: ticket.id,
    fromAdmin: true,
    adminId: admin.user.id,
    adminUsername: admin.user.username,
    contentType: "text",
    text: replyText,
    ...(delivery.ok ? { messageId: delivery.messageId } : { deliveryError: delivery.error }),
  });

  const requestHeaders = await headers();
  await logOperation(admin, {
    action: delivery.ok ? "回复用户反馈工单" : "回复用户反馈工单（送达失败）",
    target: `工单 #${String(ticket.id)} · 机器人 #${String(ticket.botId)} · 用户 ${String(ticket.userId)}`,
    detail: delivery.ok ? `消息 #${delivery.messageId}` : delivery.error,
    headers: requestHeaders,
  });
  revalidatePath("/admin/feedback");
  redirect(
    pagePath(
      delivery.ok
        ? { id: idRaw, saved: "replied" }
        : { id: idRaw, error: "deliver-failed", message: delivery.error.slice(0, 200) },
    ),
  );
}

export async function closeFeedbackTicketAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("feedback:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(pagePath({ error: "missing-id" }));
  const ticket = await getFeedbackTicket(BigInt(idRaw));
  if (!ticket) redirect(pagePath({ error: "missing-id" }));
  await setFeedbackTicketStatus(ticket.id, FEEDBACK_TICKET_STATUS.CLOSED);
  await logOperation(admin, {
    action: "关闭用户反馈工单",
    target: `工单 #${String(ticket.id)} · 机器人 #${String(ticket.botId)}`,
    headers: await headers(),
  });
  revalidatePath("/admin/feedback");
  redirect(pagePath({ id: idRaw, saved: "closed" }));
}

export async function reopenFeedbackTicketAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("feedback:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(pagePath({ error: "missing-id" }));
  const ticket = await getFeedbackTicket(BigInt(idRaw));
  if (!ticket) redirect(pagePath({ error: "missing-id" }));
  await setFeedbackTicketStatus(ticket.id, FEEDBACK_TICKET_STATUS.OPEN);
  await logOperation(admin, {
    action: "重新打开用户反馈工单",
    target: `工单 #${String(ticket.id)} · 机器人 #${String(ticket.botId)}`,
    headers: await headers(),
  });
  revalidatePath("/admin/feedback");
  redirect(pagePath({ id: idRaw, saved: "reopened" }));
}

export async function deleteFeedbackTicketAction(formData: FormData): Promise<void> {
  const admin = await requirePermission("feedback:manage");
  const idRaw = String(formData.get("id") ?? "").trim();
  if (!/^\d+$/.test(idRaw)) redirect(pagePath({ error: "missing-id" }));
  const ticket = await getFeedbackTicket(BigInt(idRaw));
  if (!ticket) redirect(pagePath({ error: "missing-id" }));
  await deleteFeedbackTicket(ticket.id);
  await logOperation(admin, {
    action: "删除用户反馈工单",
    target: `工单 #${String(ticket.id)} · 机器人 #${String(ticket.botId)} · 用户 ${String(ticket.userId)}`,
    headers: await headers(),
  });
  revalidatePath("/admin/feedback");
  redirect(pagePath({ saved: "deleted" }));
}
