/**
 * 广告发布服务（v4.0.4）：
 * - 广告配置（ad_campaigns）只含广告本身数据；发布账号 = 在「机器人管理 → 功能配置 →
 *   广告配置」中开启并关联了该广告的机器人（bots.config.adBot.campaignIds，
 *   每个广告机器人支持多条广告、多个广告机器人可关联同一条广告）；
 * - 目标会话 = 关联机器人在本系统登记的全部群组/频道（group_bot_admins，active）；
 * - 内容管道：wangeditor 富文本 → 联盟头拼接 → Telegram HTML（buildAdTelegramHtml）
 *   → 点击追踪链接改写（ad-clicks，公网基址可用时）；
 *   媒体件从 StorageDriver 读回字节，经 Bot API multipart（InputFile）直接上传
 *   Telegram 服务器 —— 与在 APP 中发布图文/视频消息一致（1 件=单图/单视频+说明，
 *   2-9 件=宫格相册 sendMediaGroup，支持图片+视频混合）；
 * - v4.0.4 内嵌按钮（ad_campaigns.buttons）：纯文字与单件媒体消息经 reply_markup
 *   携带（VIEW BOT / 加入游戏 / 为Ta助力等蓝色按钮，置顶消息首按钮会出现在
 *   Telegram 置顶栏）；按钮 URL 经点击追踪改写；相册消息由 Bot API 限制不携带
 *   （保存侧已校验拦截）；
 * - 发布时段（start_at/end_at）对定时与手动发布都生效：窗口外拒绝执行；
 * - v4.0.4 单置顶：置顶广告重复发布时先 unpin 本广告此前仍置顶的旧消息再 pin
 *   新消息 —— 同一广告在同一会话始终只有一条置顶（不同广告互不影响，各自独立置顶）；
 * - 每个目标会话独立落库 ad_publish_logs（成功/失败/置顶结果），单点失败不阻断；
 * - 同时到期的多条广告按机器人配置顺序（campaignIds 数组序）发布。
 */
import type { InlineKeyboardMarkup, InputMediaPhoto, InputMediaVideo } from "grammy/types";
import { InputFile } from "grammy";
import { getStorage } from "@/database/bindings";
import {
  getActivePinnedAdLog,
  getAdAlliance,
  getAdCampaign,
  insertAdPublishLog,
  listAdPublishLogs,
  listBots,
  listDueAdCampaigns,
  listGroupBotAdmins,
  listGroupSettings,
  markAdCampaignRun,
  markAdPublishLogUnpinned,
  type AdCampaignRow,
  type AdPublishLogRow,
} from "@/database/operations";
import { parseTgApiBotConfig } from "@/services/tgapi-config";
import { botByToken, describeSyncError, withTelegramTimeout } from "@/services/telegram-sync";
import { readAdCampaignIds } from "@/services/bot-kind";
import { buildAdTelegramHtml, nextAdRunAt } from "@/services/ad-campaigns";
import { trackAdButtonUrl, trackAdHtmlLinks } from "@/services/ad-clicks";

export const AD_SCHEDULER_INTERVAL_MS = 30_000;

export interface AdPublishSummary {
  /** 目标会话数（跨机器人去重后） */
  total: number;
  success: number;
  failed: number;
  pinned: number;
  errors: string[];
}

export interface AdUnpinSummary {
  total: number;
  success: number;
  failed: number;
  errors: string[];
}

let adSchedulerTimer: NodeJS.Timeout | null = null;
let adSchedulerRunning = false;
const activeCampaignPublishes = new Set<bigint>();

interface AdBotTarget {
  botId: bigint;
  token: string;
  chatId: string;
  chatTitle: string;
}

/** 找到关联某广告的全部启用广告机器人（排除 TGAPI 申请机器人）及其登记群组 */
async function resolveAdTargets(campaignId: bigint): Promise<AdBotTarget[]> {
  const bots = await listBots();
  const adBots = bots.filter(
    (bot) =>
      bot.enabled &&
      !parseTgApiBotConfig(bot.config).enabled &&
      readAdCampaignIds(bot.config).includes(String(campaignId)),
  );
  if (adBots.length === 0) return [];
  const groups = await listGroupSettings();
  const titleByChat = new Map(groups.map((group) => [String(group.chatId), group.chatTitle ?? ""]));
  const admins = await listGroupBotAdmins();
  const targets: AdBotTarget[] = [];
  const seenChats = new Set<string>();
  for (const bot of adBots) {
    const rows = admins.filter((row) => row.botId === bot.id && row.status === "active");
    for (const row of rows) {
      const chatId = String(row.chatId);
      if (seenChats.has(chatId)) continue;
      seenChats.add(chatId);
      targets.push({
        botId: bot.id,
        token: bot.token,
        chatId,
        chatTitle: titleByChat.get(chatId) ?? chatId,
      });
    }
  }
  return targets;
}

/**
 * v4.0.3 多广告排序：同时到期的广告按「关联广告机器人配置的 campaignIds 顺序」
 * 发布（取该广告在全部关联机器人中的最小序号），保证同一机器人的多条广告
 * 在群里按配置顺序出现；无关联机器人的排最后（发布时会报无通道）。
 */
async function sortDueCampaignsByBotOrder(campaigns: AdCampaignRow[]): Promise<AdCampaignRow[]> {
  const bots = await listBots();
  const orderByCampaign = new Map<string, number>();
  for (const bot of bots) {
    if (!bot.enabled || parseTgApiBotConfig(bot.config).enabled) continue;
    const ids = readAdCampaignIds(bot.config);
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      const current = orderByCampaign.get(id);
      if (current === undefined || index < current) orderByCampaign.set(id, index);
    }
  }
  return [...campaigns].sort(
    (a, b) =>
      (orderByCampaign.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER) -
      (orderByCampaign.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER),
  );
}

/**
 * v4.0.3 发布时段窗口校验：开始前/结束后一律拒绝（手动与定时同规则，
 * 定时到期扫描已在 SQL 侧过滤，这里是发布前的统一闸门）。
 */
function assertInsidePublishWindow(campaign: AdCampaignRow, now: Date): void {
  if (campaign.startAt && now.getTime() < campaign.startAt.getTime()) {
    throw new Error("该广告尚未到发布开始时间，不能发布");
  }
  if (campaign.endAt && now.getTime() > campaign.endAt.getTime()) {
    throw new Error("该广告已超过发布结束时间，不能发布");
  }
}

/** 读取媒体件字节（StorageDriver）；任一件缺失/读失败 → 抛错中止本次发布 */
async function loadMediaBytes(campaign: AdCampaignRow): Promise<Map<number, Uint8Array>> {
  const bytes = new Map<number, Uint8Array>();
  if (campaign.contentType !== "media") return bytes;
  const storage = getStorage();
  for (let index = 0; index < campaign.media.length; index += 1) {
    const item = campaign.media[index];
    const data = await storage.get(item.key);
    if (!data || data.byteLength === 0) {
      throw new Error(`媒体件「${item.name || item.key}」在服务器存储中不存在或为空，请重新上传`);
    }
    bytes.set(index, data);
  }
  return bytes;
}

/** StorageDriver 字节 → grammY InputFile（Bot API multipart 直传 Telegram 服务器） */
function toInputFile(file: { bytes: Uint8Array; name: string }): InputFile {
  return new InputFile(file.bytes, file.name);
}

/** 同一广告的发布互斥：手动发布与调度器并发时只允许一个在途，避免重复发送。 */
export async function publishAdCampaign(
  campaign: AdCampaignRow,
  options: { trigger: "manual" | "scheduled"; now?: Date },
): Promise<AdPublishSummary> {
  if (activeCampaignPublishes.has(campaign.id)) {
    throw new Error("该广告正在发布中，请稍后再试");
  }
  activeCampaignPublishes.add(campaign.id);
  try {
    return await publishAdCampaignUnlocked(campaign, options);
  } finally {
    activeCampaignPublishes.delete(campaign.id);
  }
}

async function publishAdCampaignUnlocked(
  campaign: AdCampaignRow,
  options: { trigger: "manual" | "scheduled"; now?: Date },
): Promise<AdPublishSummary> {
  const now = options.now ?? new Date();
  assertInsidePublishWindow(campaign, now);
  const targets = await resolveAdTargets(campaign.id);
  if (targets.length === 0) {
    throw new Error(
      "该广告还没有可用的发布通道：请在「机器人管理 → 功能配置 → 广告配置」中开启并选择本广告，且机器人已登记至少一个群组/频道",
    );
  }
  const mediaBytes = await loadMediaBytes(campaign);

  // v4.0.3 内容管道：联盟头拼接 + 点击追踪链接改写（公网基址可用时）
  const alliance =
    campaign.allianceEnabled && campaign.allianceId !== null
      ? await getAdAlliance(campaign.allianceId)
      : null;
  const telegramHtml = await trackAdHtmlLinks(
    buildAdTelegramHtml(campaign, alliance),
    String(campaign.id),
  );

  // v4.0.4 内嵌按钮：按钮 URL 经点击追踪改写后构建 InlineKeyboardMarkup；
  // 相册消息（≥2 件媒体）不带按钮（Bot API sendMediaGroup 无 reply_markup，保存侧已拦截）
  let replyMarkup: InlineKeyboardMarkup | undefined;
  if (campaign.buttons.length > 0) {
    const rows = await Promise.all(
      campaign.buttons.map((row) =>
        Promise.all(
          row.map(async (button) => ({
            text: button.text,
            url: await trackAdButtonUrl(button.url, String(campaign.id)),
          })),
        ),
      ),
    );
    replyMarkup = { inline_keyboard: rows };
  }

  const summary: AdPublishSummary = { total: targets.length, success: 0, failed: 0, pinned: 0, errors: [] };
  let firstError: string | null = null;

  for (const target of targets) {
    const api = botByToken(target.token).api;
    let messageIds: number[] = [];
    let pinned = false;
    let status = "success";
    let errorText: string | null = null;

    try {
      if (campaign.contentType === "media" && campaign.media.length > 0) {
        const caption = telegramHtml || undefined;
        if (campaign.media.length === 1) {
          const item = campaign.media[0];
          const file = { bytes: mediaBytes.get(0)!, name: item.name || item.key };
          if (item.type === "photo") {
            const sent = await withTelegramTimeout(
              api.sendPhoto(target.chatId, toInputFile(file), {
                caption,
                parse_mode: "HTML",
                ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
              }),
            );
            messageIds = [sent.message_id];
          } else {
            const sent = await withTelegramTimeout(
              api.sendVideo(target.chatId, toInputFile(file), {
                caption,
                parse_mode: "HTML",
                ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
              }),
            );
            messageIds = [sent.message_id];
          }
        } else {
          const items: (InputMediaPhoto | InputMediaVideo)[] = campaign.media.map(
            (item, index) => {
              const media = toInputFile({ bytes: mediaBytes.get(index)!, name: item.name || item.key });
              if (item.type === "video") {
                return {
                  type: "video" as const,
                  media,
                  ...(index === 0 && caption ? { caption, parse_mode: "HTML" as const } : {}),
                };
              }
              return {
                type: "photo" as const,
                media,
                ...(index === 0 && caption ? { caption, parse_mode: "HTML" as const } : {}),
              };
            },
          );
          const sent = await withTelegramTimeout(api.sendMediaGroup(target.chatId, items));
          messageIds = sent.map((message) => message.message_id);
        }
      } else {
        const text = telegramHtml;
        const sent = await withTelegramTimeout(
          api.sendMessage(target.chatId, text || "（无内容）", {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          }),
        );
        messageIds = [sent.message_id];
      }
      if (campaign.pin && messageIds.length > 0) {
        // v4.0.4 单置顶：先 unpin 本广告此前在该会话仍置顶的旧消息，再 pin 新消息 ——
        // 同一广告在同一会话永远只有一条置顶；unpin 旧消息失败不阻断新消息置顶
        // （旧行状态保留，管理端「取消置顶」仍可重试）
        const previousPinned = await getActivePinnedAdLog(campaign.id, target.chatId);
        if (previousPinned && previousPinned.messageId !== null) {
          try {
            await withTelegramTimeout(
              api.unpinChatMessage(target.chatId, previousPinned.messageId),
            );
            await markAdPublishLogUnpinned(previousPinned.id);
          } catch (unpinError) {
            console.warn(
              `[ad] 广告 #${String(campaign.id)} 会话「${target.chatTitle || target.chatId}」旧置顶消息 ` +
                `#${previousPinned.messageId} 取消置顶失败（继续置顶新消息）：${describeSyncError(unpinError)}`,
            );
          }
        }
        try {
          await withTelegramTimeout(
            api.pinChatMessage(target.chatId, messageIds[0], { disable_notification: true }),
          );
          pinned = true;
          summary.pinned += 1;
        } catch (pinError) {
          status = "failed";
          errorText = `消息已发送，但置顶失败：${describeSyncError(pinError)}`;
        }
      }
    } catch (sendError) {
      status = "failed";
      errorText = describeSyncError(sendError);
    }

    if (status === "success") {
      summary.success += 1;
    } else {
      summary.failed += 1;
      if (errorText) {
        summary.errors.push(`${target.chatTitle || target.chatId}：${errorText}`);
        if (firstError === null) firstError = errorText;
      }
    }
    try {
      await insertAdPublishLog({
        campaignId: campaign.id,
        chatId: target.chatId,
        chatTitle: target.chatTitle,
        messageId: messageIds[0] ?? null,
        pinned,
        status,
        errorText,
        publishedAt: now,
      });
    } catch (logError) {
      console.error(`[ad] 广告 #${String(campaign.id)} 写入发布日志失败：`, logError);
      summary.errors.push(`${target.chatTitle || target.chatId}：发布日志写入失败`);
      if (firstError === null) firstError = describeSyncError(logError);
    }
  }

  const nextRunAt =
    options.trigger === "scheduled"
      ? nextAdRunAt(campaign.scheduleMode, campaign.intervalMinutes, now)
      : campaign.scheduleMode === "once"
        ? null
        : campaign.nextRunAt;
  await markAdCampaignRun({
    id: campaign.id,
    lastRunAt: now,
    nextRunAt,
    lastError: firstError,
  });
  return summary;
}

/** 取消某条广告当前仍置顶的全部消息（按发布日志逐条 unpin，失败保留可重试）。 */
export async function unpinAdCampaign(id: bigint): Promise<AdUnpinSummary> {
  const campaign = await getAdCampaign(id);
  if (!campaign) throw new Error("广告不存在");
  const targets = await resolveAdTargets(campaign.id);
  if (targets.length === 0) {
    throw new Error(
      "该广告没有关联的广告机器人（或机器人未登记群组），无法执行取消置顶；请先在机器人功能配置中关联本广告",
    );
  }
  const apiByChat = new Map(targets.map((target) => [target.chatId, botByToken(target.token).api]));
  const logs: AdPublishLogRow[] = (await listAdPublishLogs(campaign.id, 500)).filter(
    (log) => log.pinned && log.unpinnedAt === null,
  );
  const summary: AdUnpinSummary = { total: logs.length, success: 0, failed: 0, errors: [] };
  for (const log of logs) {
    if (log.messageId === null) {
      summary.failed += 1;
      summary.errors.push(`${log.chatTitle || log.chatId}：缺少消息 ID，无法取消置顶`);
      continue;
    }
    const api = apiByChat.get(log.chatId) ?? apiByChat.values().next().value;
    if (!api) {
      summary.failed += 1;
      summary.errors.push(`${log.chatTitle || log.chatId}：找不到可执行取消置顶的机器人`);
      continue;
    }
    try {
      await withTelegramTimeout(api.unpinChatMessage(log.chatId, log.messageId));
      await markAdPublishLogUnpinned(log.id);
      summary.success += 1;
    } catch (error) {
      summary.failed += 1;
      summary.errors.push(`${log.chatTitle || log.chatId}：${describeSyncError(error)}`);
    }
  }
  return summary;
}

/** 扫描并发布到期的定时广告；进程内互斥，避免手动发布与调度并发重复发送。 */
export async function runDueAdCampaigns(now = new Date()): Promise<number> {
  if (adSchedulerRunning) return 0;
  adSchedulerRunning = true;
  try {
    const dueRaw = await listDueAdCampaigns(now.toISOString());
    // v4.0.3 多广告排序：按关联广告机器人配置的顺序发布同时到期的广告
    const due = await sortDueCampaignsByBotOrder(dueRaw);
    let published = 0;
    for (const campaign of due) {
      try {
        const summary = await publishAdCampaign(campaign, { trigger: "scheduled", now });
        published += 1;
        console.log(
          `[ad-scheduler] 广告 #${String(campaign.id)}「${campaign.title}」已发布：` +
            `成功 ${summary.success}/${summary.total}，置顶 ${summary.pinned}` +
            (summary.errors.length ? `，失败 ${summary.failed}` : ""),
        );
        if (summary.errors.length > 0) {
          console.warn(`[ad-scheduler] 广告 #${String(campaign.id)} 发布错误：`, summary.errors);
        }
      } catch (error) {
        const message = describeSyncError(error);
        console.error(`[ad-scheduler] 广告 #${String(campaign.id)} 发布失败：`, error);
        const next =
          campaign.scheduleMode === "interval"
            ? nextAdRunAt(campaign.scheduleMode, campaign.intervalMinutes, now)
            : null;
        await markAdCampaignRun({
          id: campaign.id,
          lastRunAt: now,
          nextRunAt: next,
          lastError: message,
        });
      }
    }
    return published;
  } finally {
    adSchedulerRunning = false;
  }
}

export function startAdScheduler(): void {
  if (adSchedulerTimer) return;
  void runDueAdCampaigns().catch((error) => {
    console.error("[ad-scheduler] 首次扫描失败：", error);
  });
  adSchedulerTimer = setInterval(() => {
    void runDueAdCampaigns().catch((error) => {
      console.error("[ad-scheduler] 定时扫描失败：", error);
    });
  }, AD_SCHEDULER_INTERVAL_MS);
  adSchedulerTimer.unref?.();
  console.log(`[ad-scheduler] 广告定时发布调度器已启动（每 ${AD_SCHEDULER_INTERVAL_MS / 1000}s 扫描）`);
}

export function stopAdScheduler(): void {
  if (adSchedulerTimer) {
    clearInterval(adSchedulerTimer);
    adSchedulerTimer = null;
  }
}
