import { executeRun, queryAll, queryOne, type SqlParam, type SqlRow } from "@/database/client";

/**
 * 用户反馈（客服支持工单，v4.0.8）数据访问层。
 *
 * 表结构在 ensureFeedbackTables 中惰性创建（node:sqlite 与 D1 双端幂等），与
 * prisma/schema.sql、prisma/sql-upgrade-v4.0.8.sql、bootstrap.ts ensureMigrations
 * 保持同一份 DDL 语义：
 * - feedback_tickets：用户通过机器人「客服支持 / 用户反馈」交互提交的工单
 *   （一条用户消息 = 一张工单；bot_id + user_id 维度隔离）；
 * - feedback_replies：工单往来消息（from_admin=1 客服在管理后台的回复，=0 用户补充说明），
 *   客服回复经机器人私聊送达用户，送达结果（message_id / delivery_error）随行记录。
 */

export const FEEDBACK_TICKET_STATUS = {
  OPEN: "open",
  REPLIED: "replied",
  CLOSED: "closed",
} as const;

export type FeedbackTicketStatus = (typeof FEEDBACK_TICKET_STATUS)[keyof typeof FEEDBACK_TICKET_STATUS];

export interface FeedbackTicketRow {
  id: bigint;
  botId: bigint;
  userId: bigint;
  chatId: bigint;
  username: string | null;
  firstName: string | null;
  /** v4.0.9 接收工单的机器人名称（提交时记录，机器人改名/删除后仍可追溯） */
  botName: string | null;
  /** v4.0.9 用户手机号（能获取到时记录：TGAPI 申请记录或用户向机器人共享过手机号；否则 null） */
  phone: string | null;
  contentType: string;
  text: string | null;
  fileId: string | null;
  messageId: number | null;
  status: FeedbackTicketStatus;
  createdTime: Date;
  updatedTime: Date;
  /** 列表联表统计：该工单的往来条数（客服回复 + 用户补充） */
  replyCount: number;
  /** 最近一条往来时间（无往来 = NULL） */
  lastReplyTime: Date | null;
}

export interface FeedbackReplyRow {
  id: bigint;
  ticketId: bigint;
  fromAdmin: boolean;
  adminId: bigint | null;
  adminUsername: string | null;
  contentType: string;
  text: string;
  fileId: string | null;
  messageId: number | null;
  deliveryError: string | null;
  createdTime: Date;
}

export interface CreateFeedbackTicketInput {
  botId: bigint;
  userId: bigint;
  chatId: bigint;
  username: string | null;
  firstName: string | null;
  /** v4.0.9 接收工单的机器人名称 */
  botName?: string | null;
  /** v4.0.9 用户手机号（可获取到时） */
  phone?: string | null;
  contentType: string;
  text: string | null;
  fileId: string | null;
  messageId: number | null;
}

export interface AppendFeedbackReplyInput {
  ticketId: bigint;
  fromAdmin: boolean;
  adminId?: bigint | null;
  adminUsername?: string | null;
  contentType: string;
  text: string;
  fileId?: string | null;
  messageId?: number | null;
  deliveryError?: string | null;
}

let feedbackTablesReady: Promise<void> | null = null;

export function ensureFeedbackTables(): Promise<void> {
  if (!feedbackTablesReady) {
    feedbackTablesReady = (async () => {
      await executeRun(`CREATE TABLE IF NOT EXISTS "feedback_tickets" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "bot_id" INTEGER NOT NULL,
        "user_id" BIGINT NOT NULL,
        "chat_id" BIGINT NOT NULL,
        "username" TEXT,
        "first_name" TEXT,
        "bot_name" TEXT,
        "phone" TEXT,
        "content_type" TEXT NOT NULL DEFAULT 'text',
        "text" TEXT,
        "file_id" TEXT,
        "message_id" INTEGER,
        "status" TEXT NOT NULL DEFAULT 'open',
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      // v4.0.9 既有库补列：接收机器人名称与用户手机号（与 sql-upgrade-v4.0.9.sql 同一 DDL）
      const ticketCols = new Set(
        (await queryAll<{ name: string }>(`PRAGMA table_info(feedback_tickets)`)).map((col) => col.name),
      );
      if (!ticketCols.has("bot_name")) await executeRun(`ALTER TABLE "feedback_tickets" ADD COLUMN "bot_name" TEXT`);
      if (!ticketCols.has("phone")) await executeRun(`ALTER TABLE "feedback_tickets" ADD COLUMN "phone" TEXT`);
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_feedback_tickets_bot_status" ON "feedback_tickets"("bot_id", "status", "id" DESC)`,
      );
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_feedback_tickets_user" ON "feedback_tickets"("bot_id", "user_id", "id" DESC)`,
      );
      await executeRun(`CREATE TABLE IF NOT EXISTS "feedback_replies" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "ticket_id" INTEGER NOT NULL,
        "from_admin" INTEGER NOT NULL DEFAULT 1,
        "admin_id" INTEGER,
        "admin_username" TEXT,
        "content_type" TEXT NOT NULL DEFAULT 'text',
        "text" TEXT NOT NULL DEFAULT '',
        "file_id" TEXT,
        "message_id" INTEGER,
        "delivery_error" TEXT,
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_feedback_replies_ticket" ON "feedback_replies"("ticket_id", "id")`,
      );
    })().catch((error: unknown) => {
      feedbackTablesReady = null;
      throw error;
    });
  }
  return feedbackTablesReady;
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (typeof value === "string") return value === "" ? 0n : BigInt(value);
  return 0n;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return value === "" ? 0 : Number(value);
  return 0;
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    return new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  }
  if (typeof value === "number") return new Date(value);
  return new Date();
}

function toDateOrNull(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function isTicketStatus(value: unknown): value is FeedbackTicketStatus {
  return value === FEEDBACK_TICKET_STATUS.OPEN || value === FEEDBACK_TICKET_STATUS.REPLIED || value === FEEDBACK_TICKET_STATUS.CLOSED;
}

function mapTicketRow(row: SqlRow): FeedbackTicketRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    userId: toBigInt(row.user_id),
    chatId: toBigInt(row.chat_id),
    username: (row.username as string | null) ?? null,
    firstName: (row.first_name as string | null) ?? null,
    botName: (row.bot_name as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    contentType: String(row.content_type ?? "text"),
    text: (row.text as string | null) ?? null,
    fileId: (row.file_id as string | null) ?? null,
    messageId: row.message_id === null || row.message_id === undefined ? null : toNumber(row.message_id),
    status: isTicketStatus(row.status) ? row.status : FEEDBACK_TICKET_STATUS.OPEN,
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
    replyCount: toNumber(row.reply_count ?? 0),
    lastReplyTime: toDateOrNull(row.last_reply_time),
  };
}

function mapReplyRow(row: SqlRow): FeedbackReplyRow {
  return {
    id: toBigInt(row.id),
    ticketId: toBigInt(row.ticket_id),
    fromAdmin: row.from_admin === 1 || row.from_admin === 1n || row.from_admin === true,
    adminId: row.admin_id === null || row.admin_id === undefined ? null : toBigInt(row.admin_id),
    adminUsername: (row.admin_username as string | null) ?? null,
    contentType: String(row.content_type ?? "text"),
    text: String(row.text ?? ""),
    fileId: (row.file_id as string | null) ?? null,
    messageId: row.message_id === null || row.message_id === undefined ? null : toNumber(row.message_id),
    deliveryError: (row.delivery_error as string | null) ?? null,
    createdTime: toDate(row.created_time),
  };
}

/** 用户提交工单（一条消息 = 一张工单） */
export async function createFeedbackTicket(input: CreateFeedbackTicketInput): Promise<bigint> {
  await ensureFeedbackTables();
  const result = await executeRun(
    `INSERT INTO feedback_tickets (bot_id, user_id, chat_id, username, first_name, bot_name, phone, content_type, text, file_id, message_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.botId),
      input.userId,
      input.chatId,
      input.username,
      input.firstName,
      input.botName ?? null,
      input.phone ?? null,
      input.contentType,
      input.text,
      input.fileId,
      input.messageId,
      FEEDBACK_TICKET_STATUS.OPEN,
    ],
  );
  return BigInt(result.lastInsertRowid);
}

/** 工单追加一条往来（客服回复 / 用户补充），并刷新工单更新时间与状态 */
export async function appendFeedbackReply(input: AppendFeedbackReplyInput): Promise<bigint> {
  await ensureFeedbackTables();
  const now = new Date().toISOString();
  const result = await executeRun(
    `INSERT INTO feedback_replies (ticket_id, from_admin, admin_id, admin_username, content_type, text, file_id, message_id, delivery_error, created_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.ticketId),
      input.fromAdmin ? 1 : 0,
      input.adminId === undefined || input.adminId === null ? null : Number(input.adminId),
      input.adminUsername ?? null,
      input.contentType,
      input.text,
      input.fileId ?? null,
      input.messageId ?? null,
      input.deliveryError ?? null,
      now,
    ],
  );
  // 客服回复 → 已回复（已关闭的工单客服仍可回复并重新置为已回复）；用户补充 → 待处理（open）
  const nextStatus = input.fromAdmin ? FEEDBACK_TICKET_STATUS.REPLIED : FEEDBACK_TICKET_STATUS.OPEN;
  await executeRun(`UPDATE feedback_tickets SET status = ?, updated_time = ? WHERE id = ?`, [
    nextStatus,
    now,
    Number(input.ticketId),
  ]);
  return BigInt(result.lastInsertRowid);
}

export async function getFeedbackTicket(id: bigint): Promise<FeedbackTicketRow | null> {
  await ensureFeedbackTables();
  const row = await queryOne(
    `SELECT t.*, COUNT(r.id) AS reply_count, MAX(r.created_time) AS last_reply_time
     FROM feedback_tickets t LEFT JOIN feedback_replies r ON r.ticket_id = t.id
     WHERE t.id = ? GROUP BY t.id`,
    [Number(id)],
  );
  return row ? mapTicketRow(row) : null;
}

/** 用户在机器人内的工单列表（我的工单） */
export async function listFeedbackTicketsByUser(
  botId: bigint,
  userId: bigint,
  limit = 20,
): Promise<FeedbackTicketRow[]> {
  await ensureFeedbackTables();
  const rows = await queryAll(
    `SELECT t.*, COUNT(r.id) AS reply_count, MAX(r.created_time) AS last_reply_time
     FROM feedback_tickets t LEFT JOIN feedback_replies r ON r.ticket_id = t.id
     WHERE t.bot_id = ? AND t.user_id = ? GROUP BY t.id ORDER BY t.id DESC LIMIT ?`,
    [Number(botId), userId, limit],
  );
  return rows.map(mapTicketRow);
}

export interface ListFeedbackTicketsOptions {
  botId?: bigint;
  status?: FeedbackTicketStatus;
  userId?: bigint;
  keyword?: string;
  page: number;
  pageSize: number;
}

/** 管理后台列表（按机器人/状态/用户/关键词筛选，分页） */
export async function listFeedbackTickets(
  options: ListFeedbackTicketsOptions,
): Promise<{ rows: FeedbackTicketRow[]; total: number }> {
  await ensureFeedbackTables();
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (options.botId) {
    where.push(`t.bot_id = ?`);
    params.push(Number(options.botId));
  }
  if (options.status) {
    where.push(`t.status = ?`);
    params.push(options.status);
  }
  if (options.userId) {
    where.push(`t.user_id = ?`);
    params.push(options.userId);
  }
  if (options.keyword?.trim()) {
    where.push(`(t.text LIKE ? OR t.username LIKE ? OR CAST(t.user_id AS TEXT) LIKE ? OR t.bot_name LIKE ? OR t.phone LIKE ?)`);
    const like = `%${options.keyword.trim()}%`;
    params.push(like, like, like, like, like);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM feedback_tickets t ${whereSql}`,
    params,
  );
  const total = Number(totalRow?.total ?? 0);
  const offset = Math.max(0, (options.page - 1) * options.pageSize);
  const rows = await queryAll(
    `SELECT t.*, COUNT(r.id) AS reply_count, MAX(r.created_time) AS last_reply_time
     FROM feedback_tickets t LEFT JOIN feedback_replies r ON r.ticket_id = t.id
     ${whereSql} GROUP BY t.id ORDER BY t.updated_time DESC, t.id DESC LIMIT ? OFFSET ?`,
    [...params, options.pageSize, offset],
  );
  return { rows: rows.map(mapTicketRow), total };
}

export async function listFeedbackReplies(ticketId: bigint): Promise<FeedbackReplyRow[]> {
  await ensureFeedbackTables();
  const rows = await queryAll(
    `SELECT * FROM feedback_replies WHERE ticket_id = ? ORDER BY id ASC`,
    [Number(ticketId)],
  );
  return rows.map(mapReplyRow);
}

export async function setFeedbackTicketStatus(id: bigint, status: FeedbackTicketStatus): Promise<boolean> {
  await ensureFeedbackTables();
  const result = await executeRun(`UPDATE feedback_tickets SET status = ?, updated_time = ? WHERE id = ?`, [
    status,
    new Date().toISOString(),
    Number(id),
  ]);
  return result.changes > 0;
}

export async function deleteFeedbackTicket(id: bigint): Promise<boolean> {
  await ensureFeedbackTables();
  await executeRun(`DELETE FROM feedback_replies WHERE ticket_id = ?`, [Number(id)]);
  const result = await executeRun(`DELETE FROM feedback_tickets WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

/** 各机器人待处理（open）工单数（机器人管理列表 / 用户反馈页角标） */
export async function countOpenFeedbackTicketsByBot(): Promise<Record<string, number>> {
  await ensureFeedbackTables();
  const rows = await queryAll<{ bot_id: number; total: number }>(
    `SELECT bot_id, COUNT(*) AS total FROM feedback_tickets WHERE status = 'open' GROUP BY bot_id`,
  );
  const result: Record<string, number> = {};
  for (const row of rows) result[String(row.bot_id)] = Number(row.total);
  return result;
}
